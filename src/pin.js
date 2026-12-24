window.nearhand.on('pin', ({ name, pin }) => {
  document.getElementById('who').textContent = name;
  document.getElementById('pin').textContent = `${pin.slice(0, 3)} ${pin.slice(3)}`;
});
document.getElementById('stop').onclick = () => window.nearhand.send('pin-refuse');
