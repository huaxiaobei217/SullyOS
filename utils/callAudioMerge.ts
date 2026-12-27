/**
 * 通话语音整合合并工具（个人二改）：
 * 解决多条 ElevenLabs WAV 语音被直接 new Blob(..., { type: 'audio/mpeg' }) 硬拼后，
 * 体积高达 20+ MB 但播放器只读第一句 44 字节 WAV 头、只能播几秒的 bug。
 *
 * - 全为 PCM WAV 且参数一致：剥离各段头、可选插入短停顿静音、只写一个总长度正确的 WAV 头（.wav）
 * - 全为 MP3：去掉每段多余的 ID3v2 / Xing / VBRI 帧头后再拼，避免播放器把总时长误读成第一句（.mp3）
 * - 混合格式或采样率不一致：在浏览器里用 AudioContext 解码后统一重编码为单文件 PCM WAV（.wav）
 */

export interface MergedCallAudio {
  blob: Blob;
  ext: 'wav' | 'mp3';
  mime: string;
}

interface WavInfo {
  audioFormat: number;
  channels: number;
  sampleRate: number;
  bitsPerSample: number;
  pcm: Uint8Array;
}

const readAscii = (bytes: Uint8Array, offset: number, length: number): string => {
  let s = '';
  for (let i = 0; i < length && offset + i < bytes.length; i += 1) {
    s += String.fromCharCode(bytes[offset + i]);
  }
  return s;
};

const writeAscii = (view: DataView, offset: number, text: string): void => {
  for (let i = 0; i < text.length; i += 1) {
    view.setUint8(offset + i, text.charCodeAt(i));
  }
};

export function isWavBytes(bytes: Uint8Array): boolean {
  return bytes.length >= 12 && readAscii(bytes, 0, 4) === 'RIFF' && readAscii(bytes, 8, 4) === 'WAVE';
}

/** 解析 RIFF/WAVE 子块（兼容 44 字节标准头以及带 LIST/fact/JUNK 的扩展头） */
export function parseWavPcm(bytes: Uint8Array): WavInfo | null {
  if (!isWavBytes(bytes)) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let audioFormat = 0;
  let channels = 0;
  let sampleRate = 0;
  let bitsPerSample = 0;
  let pcm: Uint8Array | null = null;

  let offset = 12;
  while (offset + 8 <= bytes.length) {
    const id = readAscii(bytes, offset, 4);
    const size = view.getUint32(offset + 4, true);
    const dataStart = offset + 8;
    const dataEnd = Math.min(bytes.length, dataStart + size);

    if (id === 'fmt ' && dataEnd - dataStart >= 16) {
      audioFormat = view.getUint16(dataStart, true);
      channels = view.getUint16(dataStart + 2, true);
      sampleRate = view.getUint32(dataStart + 4, true);
      bitsPerSample = view.getUint16(dataStart + 14, true);
    } else if (id === 'data') {
      pcm = bytes.subarray(dataStart, dataEnd);
    }
    offset = dataStart + size + (size % 2);
  }

  if (!pcm || !channels || !sampleRate || !bitsPerSample) return null;
  return { audioFormat, channels, sampleRate, bitsPerSample, pcm };
}

export function buildWavBytes(
  pcmChunks: Uint8Array[],
  sampleRate: number,
  channels = 1,
  bitsPerSample = 16,
): Uint8Array {
  const bytesPerSample = bitsPerSample / 8;
  const blockAlign = channels * bytesPerSample;
  const byteRate = sampleRate * blockAlign;
  const totalData = pcmChunks.reduce((sum, c) => sum + c.byteLength, 0);
  const out = new Uint8Array(44 + totalData);
  const view = new DataView(out.buffer);

  writeAscii(view, 0, 'RIFF');
  view.setUint32(4, 36 + totalData, true);
  writeAscii(view, 8, 'WAVE');
  writeAscii(view, 12, 'fmt ');
  view.setUint32(16, 16, true); // PCM fmt chunk size
  view.setUint16(20, 1, true); // PCM format = 1
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);
  writeAscii(view, 36, 'data');
  view.setUint32(40, totalData, true);

  let pos = 44;
  for (const chunk of pcmChunks) {
    out.set(chunk, pos);
    pos += chunk.byteLength;
  }
  return out;
}

/** 剥离 MP3 开头的 ID3v2 标签和结尾的 ID3v1 标签 */
export function stripMp3Tags(bytes: Uint8Array): Uint8Array {
  let start = 0;
  let end = bytes.length;
  if (bytes.length >= 10 && readAscii(bytes, 0, 3) === 'ID3') {
    const size =
      ((bytes[6] & 0x7f) << 21) |
      ((bytes[7] & 0x7f) << 14) |
      ((bytes[8] & 0x7f) << 7) |
      (bytes[9] & 0x7f);
    start = Math.min(bytes.length, 10 + size);
  }
  if (end - start >= 128 && readAscii(bytes, end - 128, 3) === 'TAG') {
    end -= 128;
  }
  return bytes.subarray(start, end);
}

/** 判断是不是单帧 MP3 Xing/Info/VBRI 元数据头（拼多段时留着会导致时长只算第一段） */
function stripLeadingMp3InfoFrame(bytes: Uint8Array): Uint8Array {
  if (bytes.length < 40) return bytes;
  // 找第一帧同步字 0xFFE? / 0xFFF?
  if (bytes[0] !== 0xff || (bytes[1] & 0xe0) !== 0xe0) return bytes;
  const verBits = (bytes[1] >> 3) & 0x03; // 3=MPEG1, 2=MPEG2, 0=MPEG2.5
  const layerBits = (bytes[1] >> 1) & 0x03; // 1=Layer III
  if (layerBits !== 1 || verBits === 1) return bytes;
  const brIdx = (bytes[2] >> 4) & 0x0f;
  const srIdx = (bytes[2] >> 2) & 0x03;
  const pad = (bytes[2] >> 1) & 0x01;
  if (brIdx === 0 || brIdx === 15 || srIdx === 3) return bytes;
  const br1 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0];
  const br2 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0];
  const srTable: Record<number, number[]> = {
    3: [44100, 48000, 32000],
    2: [22050, 24000, 16000],
    0: [11025, 12000, 8000],
  };
  const bitrate = (verBits === 3 ? br1[brIdx] : br2[brIdx]) * 1000;
  const sampleRate = srTable[verBits][srIdx];
  const frameLen = Math.floor(((verBits === 3 ? 144 : 72) * bitrate) / sampleRate) + pad;
  if (frameLen <= 0 || frameLen > bytes.length) return bytes;
  const head = bytes.subarray(0, Math.min(frameLen, 200));
  let ascii = '';
  for (let i = 0; i < head.length; i += 1) ascii += String.fromCharCode(head[i]);
  if (ascii.includes('Xing') || ascii.includes('Info') || ascii.includes('VBRI')) {
    return bytes.subarray(frameLen);
  }
  return bytes;
}

/** 纯字节层合并（可直接在 Node 里单测）：支持全 WAV、全 MP3 */
export function mergeAudioByteArrays(parts: Uint8Array[], gapMs = 300): { bytes: Uint8Array; ext: 'wav' | 'mp3'; mime: string } | null {
  const nonEmpty = parts.filter(p => p.length > 0);
  if (!nonEmpty.length) return null;

  const wavInfos = nonEmpty.map(parseWavPcm);
  if (wavInfos.every(Boolean)) {
    const valid = wavInfos as WavInfo[];
    const first = valid[0];
    const allCompatible = valid.every(
      w =>
        w.audioFormat === 1 &&
        first.audioFormat === 1 &&
        w.sampleRate === first.sampleRate &&
        w.channels === first.channels &&
        w.bitsPerSample === first.bitsPerSample,
    );
    if (allCompatible) {
      const bytesPerFrame = first.channels * (first.bitsPerSample / 8);
      const gapFrames = Math.max(0, Math.round((first.sampleRate * gapMs) / 1000));
      const gapChunk = gapFrames > 0 ? new Uint8Array(gapFrames * bytesPerFrame) : null;
      const chunks: Uint8Array[] = [];
      for (let i = 0; i < valid.length; i += 1) {
        if (i > 0 && gapChunk) chunks.push(gapChunk);
        const alignedLen = valid[i].pcm.byteLength - (valid[i].pcm.byteLength % bytesPerFrame);
        if (alignedLen > 0) chunks.push(valid[i].pcm.subarray(0, alignedLen));
      }
      return {
        bytes: buildWavBytes(chunks, first.sampleRate, first.channels, first.bitsPerSample),
        ext: 'wav',
        mime: 'audio/wav',
      };
    }
    return null;
  }

  // 都不是 WAV 的情况下按 MP3 清理头尾标签后拼接
  if (wavInfos.every(w => !w)) {
    const cleaned = nonEmpty.map(p => stripLeadingMp3InfoFrame(stripMp3Tags(p)));
    const total = cleaned.reduce((s, c) => s + c.byteLength, 0);
    const out = new Uint8Array(total);
    let pos = 0;
    for (const c of cleaned) {
      out.set(c, pos);
      pos += c.byteLength;
    }
    return { bytes: out, ext: 'mp3', mime: 'audio/mpeg' };
  }

  return null;
}

/** 混合格式 / 不同采样率兜底：用 WebAudio 解码后统一转成 24kHz 16-bit 单声道 WAV */
async function mergeViaWebAudio(parts: Uint8Array[], gapMs = 300): Promise<MergedCallAudio> {
  const Ctor = (window as any).AudioContext || (window as any).webkitAudioContext;
  const ctx: AudioContext = new Ctor();
  try {
    const targetRate = 24000;
    const pcmChunks: Uint8Array[] = [];
    const gapFrames = Math.max(0, Math.round((targetRate * gapMs) / 1000));
    const gapChunk = gapFrames > 0 ? new Uint8Array(gapFrames * 2) : null;

    for (let i = 0; i < parts.length; i += 1) {
      const copy = parts[i].slice().buffer;
      const decoded = await ctx.decodeAudioData(copy);
      // 混成单声道并按线性插值重采样到 24kHz
      const outLen = Math.max(1, Math.round(decoded.duration * targetRate));
      const pcm = new Uint8Array(outLen * 2);
      const view = new DataView(pcm.buffer);
      const chCount = decoded.numberOfChannels;
      const ratio = decoded.sampleRate / targetRate;
      const channels: Float32Array[] = [];
      for (let c = 0; c < chCount; c += 1) channels.push(decoded.getChannelData(c));

      for (let n = 0; n < outLen; n += 1) {
        const srcPos = n * ratio;
        const i0 = Math.min(decoded.length - 1, Math.floor(srcPos));
        const i1 = Math.min(decoded.length - 1, i0 + 1);
        const frac = srcPos - i0;
        let sample = 0;
        for (let c = 0; c < chCount; c += 1) {
          sample += channels[c][i0] * (1 - frac) + channels[c][i1] * frac;
        }
        sample = Math.max(-1, Math.min(1, sample / chCount));
        view.setInt16(n * 2, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
      }
      if (i > 0 && gapChunk) pcmChunks.push(gapChunk);
      pcmChunks.push(pcm);
    }

    const wavBytes = buildWavBytes(pcmChunks, targetRate, 1, 16);
    return { blob: new Blob([wavBytes.buffer as ArrayBuffer], { type: 'audio/wav' }), ext: 'wav', mime: 'audio/wav' };
  } finally {
    await ctx.close().catch(() => {});
  }
}

/** 合并多段通话语音 Blob，自动识别真实格式并写出正确的音频文件头和后缀 */
export async function mergeCallAudioBlobs(blobs: Blob[], gapMs = 300): Promise<MergedCallAudio> {
  const parts = await Promise.all(blobs.map(async b => new Uint8Array(await b.arrayBuffer())));
  const direct = mergeAudioByteArrays(parts, gapMs);
  if (direct) {
    return {
      blob: new Blob([direct.bytes.buffer as ArrayBuffer], { type: direct.mime }),
      ext: direct.ext,
      mime: direct.mime,
    };
  }
  return mergeViaWebAudio(parts, gapMs);
}
