const { send } = window.nearhand;
for (const [id, what] of [['open', 'open'], ['x', 'close'], ['never', 'never']]) {
  document.getElementById(id).onclick = () => send('thanks', what);
}
