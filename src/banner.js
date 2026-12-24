window.nearhand.on('banner', (name) => { document.getElementById('who').textContent = `${name} está usando este PC`; });
document.getElementById('stop').onclick = () => window.nearhand.send('stop-hosting');
