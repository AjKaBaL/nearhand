// Coloca na área de transferência deste PC o que chegou pelo canal "clip" (ver clips.js).
const { call } = window.nearhand;
export const applyCopied = (kind, bytes) => (kind === 'image' ? call('clip-image', bytes) : call('clip-write', new TextDecoder().decode(bytes)));
