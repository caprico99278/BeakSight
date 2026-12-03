// PERF-03 の S13: どのページにもある共通の枠の「ヘルプ」の窓。押すと開いて中へフォーカスを移し、Esc で閉じてボタンへ戻す。送信はしない。
(() => {
  const opener = document.getElementById('help');
  const helpWindow = document.getElementById('help-window');
  opener.addEventListener('click', () => {
    helpWindow.hidden = false;
    document.getElementById('help-inner').focus();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !helpWindow.hidden) {
      helpWindow.hidden = true;
      opener.focus();
    }
  });
})();
