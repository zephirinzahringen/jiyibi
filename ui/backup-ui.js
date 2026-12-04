/**
 * 导出 / 恢复的浏览器交互（iOS Safari 优先用系统分享面板存到「文件」App）
 * 全部必须在用户点击手势的同步调用链里触发，否则 iOS 会拦截。
 */

/**
 * 优先 Web Share Level 2（iOS Safari 可把文件直接存到「文件」App），
 * 用户取消分享不算失败；不支持或失败时降级为 <a download>。
 * @returns {'shared'|'cancelled'|'downloaded'}
 */
export async function shareOrDownload({ text, fileName, mime = 'application/json' }) {
  let file = null;
  try {
    file = new File([text], fileName, { type: mime });
  } catch { /* 老 Safari 无 File 构造器，走下载 */ }

  if (file && navigator.share && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: '记一笔备份' });
      return 'shared';
    } catch (err) {
      if (err?.name === 'AbortError') return 'cancelled';
      // 分享失败（如被系统限制）则降级下载，不吞掉数据
    }
  }

  const blob = new Blob([text], { type: `${mime};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
  return 'downloaded';
}

/** 选一个 JSON 快照文件；必须在 click 回调里同步调用 */
export function pickJsonFile() {
  return new Promise((resolve, reject) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.json,application/json,text/plain';
    input.style.display = 'none';
    document.body.appendChild(input);
    input.addEventListener('change', async () => {
      const f = input.files?.[0];
      input.remove();
      if (!f) return resolve(null);
      try { resolve(await f.text()); }
      catch (err) { reject(err); }
    }, { once: true });
    input.click();
  });
}

/** 恢复前确认文案 */
export function confirmRestore(description) {
  return window.confirm(
    `即将用这份快照整包覆盖当前账本：\n\n${description}\n\n` +
    `覆盖前会自动留一份当前库的底稿（可在设置页一键回滚）。\n` +
    `当前账本里导出之后新记的账将不在快照中，确定继续吗？`
  );
}
