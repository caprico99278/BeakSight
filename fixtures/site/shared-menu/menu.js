// DEF-317: 共通のメニューのボタン（開くだけ。開いた後にもう一度押しても変わらない）。
document.getElementById('menu-button').addEventListener('click', (event) => {
  document.getElementById('site-menu').hidden = false;
  event.currentTarget.setAttribute('aria-expanded', 'true');
});
