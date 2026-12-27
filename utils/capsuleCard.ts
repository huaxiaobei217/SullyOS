/**
 * 时间胶囊分享卡片（个人二改，参考 zhimaheiye/SullyOS）：
 * 用 Canvas 2D 在本机把拆开的时间胶囊画成一张暖纸明信片 PNG（不联网、不花 token），
 * 方便存相册或发给朋友看。
 */
import type { Capsule } from './footnote';
import { shareOrDownloadBlob } from './shareExport';

const wrapLines = (ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] => {
  const out: string[] = [];
  for (const para of String(text || '').replace(/\r/g, '').split('\n')) {
    if (!para.trim()) { out.push(''); continue; }
    let line = '';
    for (const ch of Array.from(para)) {
      const test = line + ch;
      if (line && ctx.measureText(test).width > maxWidth) {
        out.push(line);
        line = ch;
      } else {
        line = test;
      }
    }
    if (line) out.push(line);
  }
  return out;
};

export async function exportCapsuleCardPng(capsule: Capsule, charName: string): Promise<void> {
  const W = 960;
  const padX = 76;
  const contentW = W - padX * 2;
  const fontSerif = '"Noto Serif SC","Songti SC","Source Han Serif SC",Georgia,serif';
  const fontSans = '-apple-system,"PingFang SC","Noto Sans SC","Microsoft YaHei",sans-serif';

  // 先用临时 canvas 测量总高度
  const measure = document.createElement('canvas').getContext('2d')!;
  const sections: { label: string; lines: string[]; box?: boolean; fontSize: number; lineH: number }[] = [];

  measure.font = `400 28px ${fontSerif}`;
  sections.push({
    label: '那时写给今天的自己',
    lines: wrapLines(measure, capsule.mine || '', contentW - 40),
    fontSize: 28,
    lineH: 48,
  });

  if (capsule.his?.trim()) {
    measure.font = `400 27px ${fontSerif}`;
    sections.push({
      label: `${charName}当时偷偷封进去的`,
      lines: wrapLines(measure, capsule.his.trim(), contentW - 40),
      fontSize: 27,
      lineH: 46,
    });
  }

  if (capsule.reaction?.trim()) {
    measure.font = `400 25px ${fontSerif}`;
    sections.push({
      label: `拆开的时候，${charName}在旁边说`,
      lines: wrapLines(measure, capsule.reaction.trim(), contentW - 76),
      box: true,
      fontSize: 25,
      lineH: 44,
    });
  }

  let H = 220; // header
  for (const s of sections) {
    H += 44; // section label
    H += s.lines.length * s.lineH;
    H += s.box ? 44 : 28;
    H += 36; // gap
  }
  H += 110; // footer
  H = Math.max(760, Math.min(3600, H));

  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;

  // 暖纸底色
  ctx.fillStyle = '#f5efe2';
  ctx.fillRect(0, 0, W, H);

  // 卡片主体
  const mx = 36, my = 36;
  ctx.fillStyle = '#fffcf4';
  ctx.fillRect(mx, my, W - mx * 2, H - my * 2);
  ctx.strokeStyle = 'rgba(122,92,62,0.22)';
  ctx.lineWidth = 2;
  ctx.strokeRect(mx + 14, my + 14, W - (mx + 14) * 2, H - (my + 14) * 2);

  // 邮戳式角标
  const sealDate = new Date(capsule.createdAt).toLocaleDateString('zh-CN');
  ctx.fillStyle = '#9a6b3f';
  ctx.font = `600 18px ${fontSans}`;
  ctx.fillText(`TIME CAPSULE · ${sealDate} 封存`, padX, 118);

  // 标题
  ctx.fillStyle = '#2d241c';
  ctx.font = `700 40px ${fontSerif}`;
  const titleLines = wrapLines(ctx, capsule.title || '无题', contentW);
  let y = 176;
  for (const tl of titleLines.slice(0, 2)) {
    ctx.fillText(tl, padX, y);
    y += 52;
  }

  // 分隔线
  ctx.strokeStyle = 'rgba(122,92,62,0.18)';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(padX, y - 14);
  ctx.lineTo(W - padX, y - 14);
  ctx.stroke();
  y += 28;

  // 正文各段
  for (let i = 0; i < sections.length; i++) {
    const s = sections[i];
    if (s.box) {
      const boxH = s.lines.length * s.lineH + 74;
      ctx.fillStyle = '#f6eedc';
      ctx.fillRect(padX, y - 8, contentW, boxH);
      ctx.fillStyle = '#8b7760';
      ctx.font = `500 19px ${fontSans}`;
      ctx.fillText(s.label, padX + 28, y + 28);
      ctx.fillStyle = '#33281f';
      ctx.font = `400 ${s.fontSize}px ${fontSerif}`;
      let by = y + 72;
      for (const line of s.lines) {
        if (line) ctx.fillText(line, padX + 28, by);
        by += s.lineH;
      }
      y += boxH + 34;
    } else {
      ctx.fillStyle = '#9a8976';
      ctx.font = `500 19px ${fontSans}`;
      ctx.fillText(s.label, padX, y + 14);
      y += 52;
      ctx.fillStyle = '#2d241c';
      ctx.font = `400 ${s.fontSize}px ${fontSerif}`;
      for (const line of s.lines) {
        if (line) ctx.fillText(line, padX, y);
        y += s.lineH;
      }
      y += 22;
      if (i < sections.length - 1 && !sections[i + 1].box) {
        ctx.save();
        ctx.setLineDash([6, 6]);
        ctx.strokeStyle = 'rgba(0,0,0,0.12)';
        ctx.beginPath();
        ctx.moveTo(padX, y);
        ctx.lineTo(W - padX, y);
        ctx.stroke();
        ctx.restore();
        y += 26;
      }
    }
  }

  // 页脚
  ctx.fillStyle = '#a89a88';
  ctx.font = `400 18px ${fontSans}`;
  ctx.fillText(`开启于 ${capsule.openOn} · ${charName} × 你`, padX, H - 72);

  const blob: Blob = await new Promise((resolve, reject) => {
    canvas.toBlob(b => (b ? resolve(b) : reject(new Error('生成图片失败'))), 'image/png');
  });
  const safeName = (capsule.title || '时间胶囊').replace(/[\\/:*?"<>|]/g, '_');
  await shareOrDownloadBlob({
    blob,
    fileName: `${safeName}-${capsule.openOn}.png`,
    shareTitle: `时间胶囊：${capsule.title || '无题'}`,
    preferDownloadOnWeb: true,
  });
}
