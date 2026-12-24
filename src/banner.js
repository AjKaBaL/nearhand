window.perto.on('banner', (name) => { document.getElementById('who').textContent = `${name} está usando este PC`; });
document.getElementById('stop').onclick = () => window.perto.send('stop-hosting');
