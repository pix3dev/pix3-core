/** The lab's look: the debug overlay's (dark, translucent), so the two read as one set of tools. */
export const STYLE = `
:host { all: initial; color-scheme: dark; }
* { box-sizing: border-box; }
[hidden] { display: none !important; }
.lab {
  position: fixed; top: 8px; right: 8px; bottom: 8px; z-index: 2147483647;
  width: min(360px, calc(100vw - 16px)); display: flex; flex-direction: column;
  font: 12px/1.4 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif;
  color: #e8e8e8; background: rgba(18, 18, 20, 0.94); border: 1px solid rgba(255,255,255,0.14);
  border-radius: 8px; user-select: none;
}
header { display: flex; align-items: center; gap: 8px; padding: 8px 8px 8px 12px; border-bottom: 1px solid rgba(255,255,255,0.1); }
header .tab { background: none; border-color: transparent; color: #a0a0a0; font-weight: 600; }
header .tab[aria-pressed="true"] { color: #ffcf33; border-color: rgba(255,207,51,0.35); }
.said { font-size: 14px; user-select: text; overflow-wrap: anywhere; }
header span { color: #a0a0a0; margin-right: auto; }
button, input, textarea { font: inherit; color: inherit; }
button {
  background: rgba(255,255,255,0.08); border: 1px solid rgba(255,255,255,0.16); border-radius: 5px;
  padding: 3px 9px; cursor: pointer;
}
button:hover:not(:disabled) { background: rgba(255,255,255,0.16); }
button:active:not(:disabled) { transform: translateY(1px); background: rgba(255,255,255,0.24); }
button:disabled { opacity: 0.4; cursor: default; }
button.main { background: #ffcf33; border-color: #ffcf33; color: #1a1a1a; font-weight: 600; }
button.main:hover:not(:disabled) { background: #ffdb66; }
button.main:active:not(:disabled) { background: #e0b11f; }
button.main.done:disabled { background: #6fd36f; border-color: #6fd36f; opacity: 1; }
button.icon { display: inline-flex; align-items: center; justify-content: center; width: 24px; height: 24px; padding: 0; border-color: transparent; background: none; }
:focus-visible { outline: 2px solid rgba(255,207,51,0.7); outline-offset: 1px; }
svg { display: block; width: 14px; height: 14px; }
.list { flex: 0 1 auto; min-height: 84px; max-height: 38%; overflow-y: auto; padding: 4px; scrollbar-width: thin; border-bottom: 1px solid rgba(255,255,255,0.1); }
.row { display: flex; align-items: center; gap: 4px; border-radius: 5px; }
.row:hover { background: rgba(255,255,255,0.06); }
.row.selected { background: rgba(255,207,51,0.18); }
.row.sounding { box-shadow: inset 3px 0 0 #6fd3ff; }
.row .open { flex: 1; min-width: 0; display: flex; align-items: center; gap: 8px; text-align: left; background: none; border: 0; padding: 5px 4px 5px 8px; }
.row .open:hover { background: none; }
.dot { flex: none; width: 8px; height: 8px; border-radius: 50%; border: 1.5px solid #8a8a8a; }
.dot.choose { background: #ffcf33; border-color: #ffcf33; }
.dot.picked { border-color: #6fd36f; }
.dot.accepted { background: #6fd36f; border-color: #6fd36f; }
.dot.stale { border-color: #ff8a5c; }
.dot.rework { background: #ff8a5c; border-color: #ff8a5c; }
.dot.busy { border-color: #6fd3ff; border-right-color: transparent; animation: turn 1s linear infinite; }
@keyframes turn { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .dot.busy { animation: none; } }
.name { flex: none; font-weight: 600; }
.use { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #a0a0a0; }
.detail { flex: 1 1 0; min-height: 0; overflow-y: auto; padding: 10px 12px 12px; display: flex; flex-direction: column; gap: 10px; scrollbar-width: thin; }
.head { display: flex; align-items: baseline; gap: 8px; }
.head b { font-size: 14px; }
.head span { color: #a0a0a0; }
.takes { display: grid; grid-template-columns: repeat(4, 1fr); gap: 5px; }
.take { position: relative; }
.take > button:first-child { display: block; width: 100%; padding: 3px 5px; text-align: left; }
.take > [aria-pressed="true"] { border-color: #ffcf33; background: rgba(255,207,51,0.14); }
.take.fresh > :first-child { border-color: #6fd3ff; }
.take .drop { position: absolute; top: 2px; right: 2px; width: 18px; height: 18px; color: #a0a0a0; opacity: 0; }
.take:hover .drop, .take:focus-within .drop { opacity: 1; }
.take .drop:hover { color: #ff8080; }
.take .drop svg { width: 11px; height: 11px; }
.coming, .takes .add { display: flex; align-items: center; justify-content: center; width: auto; height: auto; min-height: 47px; border: 1px dashed rgba(255,255,255,0.24); border-radius: 5px; }
.takes .add { color: #a0a0a0; }
.takes .add:hover { color: #ffcf33; border-color: #ffcf33; }
.takes .add svg { width: 18px; height: 18px; }
.meter { position: relative; height: 8px; border-radius: 4px; overflow: hidden; background: linear-gradient(90deg, #2f6b3a 0 70%, #8a7420 85%, #8a3030 97%); }
.meter i { position: absolute; top: 0; bottom: 0; left: 0; }
.meter .body { background: rgba(255,255,255,0.35); }
.meter .live { background: #6fd3ff; opacity: 0.75; }
.meter .tick { width: 2px; margin-left: -2px; background: #ffffff; }
.level { font-variant-numeric: tabular-nums; margin-top: -6px; }
.sent { color: #ffcf33; }
.sent.good { color: #6fd36f; }
.take canvas { display: block; width: 100%; height: 22px; }
.take.pick::after { content: ''; position: absolute; top: 6px; right: 6px; width: 7px; height: 7px; border-radius: 50%; background: #6fd36f; }
.wave { display: block; width: 100%; height: 76px; background: rgba(0,0,0,0.35); border-radius: 5px; cursor: pointer; touch-action: none; }
.line { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.db { width: 40px; font-variant-numeric: tabular-nums; }
.wave ~ .line button.icon { width: 28px; height: 28px; }
.wave ~ .line .icon svg { width: 18px; height: 18px; }
.wave ~ .line .volume svg { width: 22px; height: 22px; }
.volume path { opacity: 0.25; }
.volume[data-level="quiet"] { color: #6fd36f; }
.volume[data-level="normal"] { color: #ffcf33; }
.volume[data-level="loud"] { color: #ff8a5c; }
.volume path:nth-of-type(1), .volume:not([data-level="quiet"]) path:nth-of-type(2), .volume[data-level="loud"] path { opacity: 1; }
.toggle { color: #8a8a8a; }
.toggle[aria-pressed="true"] { color: #ffcf33; background: rgba(255,207,51,0.18); }
.actions { position: relative; }
.actions .talk { margin-left: auto; }
.pop { position: absolute; left: 0; right: 0; bottom: calc(100% + 6px); z-index: 1; display: flex; flex-direction: column; gap: 6px; padding: 10px; background: #242428; border: 1px solid rgba(255,255,255,0.24); border-radius: 6px; box-shadow: 0 6px 20px rgba(0,0,0,0.5); }
.talk[data-sent="waiting"] { color: #ff8a5c; }
.talk[data-sent="given"] { color: #6fd36f; }
.talk[aria-expanded="true"] { background: rgba(255,255,255,0.16); }
input[type="range"] { flex: 1; min-width: 60px; margin: 0; accent-color: #ffcf33; }
label { display: flex; align-items: center; gap: 5px; color: #a0a0a0; }
input[type="number"] { width: 58px; }
input[type="number"], textarea { background: rgba(0,0,0,0.35); border: 1px solid rgba(255,255,255,0.16); border-radius: 5px; padding: 3px 6px; color: #e8e8e8; }
textarea { width: 100%; resize: vertical; display: block; user-select: text; }
.part { display: flex; flex-direction: column; gap: 6px; border-top: 1px solid rgba(255,255,255,0.1); padding-top: 10px; }
.muted { color: #a0a0a0; }
.bad { color: #ff8080; }
.note { user-select: text; white-space: pre-wrap; overflow-wrap: anywhere; }
a { color: #6fd3ff; }
.lab.drop { outline: 2px dashed #ffcf33; outline-offset: -4px; }
`;
