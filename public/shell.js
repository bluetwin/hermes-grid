// The city's HUD markup and styles, mounted inside a shadow root by mountCity().
export const CSS = `
  :host { --c: #19e6ff; --dim: #5b7a8c; --bg: #02040a; --warn: #ff3355; --ok: #3dff8b; }
  * { box-sizing: border-box; }
  .wrap { position: absolute; inset: 0; margin: 0; background: var(--bg); overflow: hidden; font-size: 16px; line-height: normal; text-align: left;
    font-family: ui-monospace, "SF Mono", Menlo, Consolas, monospace; color: #cfefff; }
  canvas#scene { position: absolute; width: 100%; height: 100%; touch-action: none; inset: 0; display: block; }
  .hud { position: absolute; pointer-events: none; text-shadow: 0 0 8px rgba(25,230,255,.55); }
  .panel { background: rgba(2,8,18,.62); border: 1px solid rgba(25,230,255,.35);
    box-shadow: 0 0 18px rgba(25,230,255,.12), inset 0 0 24px rgba(25,230,255,.05);
    backdrop-filter: blur(3px); }
  #top { top: 14px; left: 16px; right: 16px; display: flex; gap: 14px; align-items: stretch; }
  #brand { padding: 10px 16px; letter-spacing: .28em; font-size: 15px; color: var(--c); white-space: nowrap; }
  #brand small { display: block; letter-spacing: .18em; font-size: 10px; color: var(--dim); margin-top: 3px; }
  #stats { display: flex; gap: 0; }
  .stat { padding: 8px 16px; border-left: 1px solid rgba(25,230,255,.2); min-width: 92px; }
  .stat:first-child { border-left: 0; }
  .stat b { display: block; font-size: 22px; font-weight: 500; color: #fff; }
  .stat span { font-size: 10px; letter-spacing: .16em; color: var(--dim); text-transform: uppercase; }
  .stat.warn b { color: var(--warn); text-shadow: 0 0 10px rgba(255,51,85,.7); }
  .stat.merge b { color: #ffe08a; text-shadow: 0 0 10px rgba(255,224,138,.6); }
  .stat.ok b { color: var(--ok); text-shadow: 0 0 10px rgba(61,255,139,.6); }
  #clock { margin-left: auto; padding: 10px 16px; font-size: 20px; color: #fff; text-align: right; }
  #clock small { display: block; font-size: 10px; letter-spacing: .16em; color: var(--dim); }
  #roster { top: 96px; right: 16px; width: 350px; padding: 10px 12px; pointer-events: auto; }
  #feed { bottom: 16px; left: 16px; width: 400px; max-height: 34%; padding: 10px 12px; overflow: hidden; }
  #feed { pointer-events: auto; } #feed h4 { cursor: pointer; }
  #feed.less h4 { margin-bottom: 6px; } #feed.less .ev:nth-child(n+4) { display: none; }
  h4 { margin: 0 0 8px; font-size: 10px; letter-spacing: .22em; color: var(--dim); font-weight: 500; }
  .agent { display: flex; align-items: center; gap: 8px; padding: 4px 0; font-size: 12px; cursor: pointer; }
  .agent i { width: 9px; height: 9px; border-radius: 50%; flex: none; }
  .agent .n { width: 62px; color: #fff; }
  .agent .m { width: 58px; font-size: 10px; color: var(--dim); white-space: nowrap; }
  .agent .s { color: var(--dim); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: 1; }
  .agent.working .s { color: #cfefff; }
  .ev { font-size: 11px; line-height: 1.5; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; color: #9fc4d6; }
  .ev time { color: var(--dim); margin-right: 6px; }
  .ev b { font-weight: 500; margin-right: 6px; }
  .k-completed b { color: var(--ok); } .k-blocked b, .k-crashed b, .k-gave_up b { color: var(--warn); }
  .k-claimed b { color: var(--c); } .k-created b { color: #c9a6ff; } .k-review_requested b, .k-changes_requested b { color: #ffb84d; }
  .agent.follow .n { text-decoration: underline; }
  .pw { display: flex; align-items: center; gap: 8px; font-size: 11px; padding: 2px 0; }
  .pw .n { width: 62px; color: #9fc4d6; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; } #spend .pw .n { width: 84px; } .pw .v { width: 44px; text-align: right; color: #fff; }
  .pw .bar { flex: 1; height: 6px; background: rgba(25,230,255,.08); } .pw .bar i { display: block; height: 100%; }
  #replay { bottom: 16px; left: 50%; transform: translateX(-50%); padding: 8px 12px; display: flex; gap: 10px; align-items: center; pointer-events: auto; white-space: nowrap; }
  #replay button { background: transparent; border: 1px solid rgba(25,230,255,.45); color: var(--c); font: inherit; font-size: 11px;
    letter-spacing: .14em; padding: 5px 10px; cursor: pointer; } #replay button:hover { background: rgba(25,230,255,.15); }
  #replay .on { display: none; } .wrap.replaying #replay .on { display: inline-block; } .wrap.replaying #replay .off { display: none; }
  #r-range { width: 260px; accent-color: #19e6ff; } #r-time { font-size: 12px; color: #fff; min-width: 108px; }
  #r-live { color: var(--ok) !important; border-color: rgba(61,255,139,.5) !important; }
  .wrap.replaying #brand { color: #ffb84d; } .wrap.replaying #clock span { color: #ffb84d; }
  #inspect { bottom: 16px; right: 16px; width: 340px; padding: 12px 14px; display: none; pointer-events: auto; }
  #inspect .t { font-size: 13px; color: #fff; line-height: 1.4; margin-bottom: 8px; }
  #inspect .r { font-size: 11px; color: #9fc4d6; line-height: 1.6; }
  #inspect .r span { color: var(--dim); display: inline-block; width: 78px; }
  #inspect .x { position: absolute; top: 6px; right: 10px; cursor: pointer; color: var(--dim); }
  #hint { top: 84px; left: 50%; transform: translateX(-50%); white-space: nowrap; font-size: 10px; letter-spacing: .14em; color: var(--dim); }
  #legend { bottom: 64px; left: 50%; transform: translateX(-50%); padding: 6px 12px; font-size: 10px; letter-spacing: .14em; color: #cfefff; width: 520px; text-align: center; line-height: 1.6; display: none; }
  .wrap.worklayer #legend { display: block; }
  #leftcol { top: 96px; left: 16px; width: 400px; bottom: 150px; display: flex; flex-direction: column; gap: 10px; }
  #blocked { flex: 0 1 auto; min-height: 38px; overflow-y: auto; padding: 10px 12px; pointer-events: auto; }
  #waiting { flex: 0 0 auto; padding: 10px 12px; pointer-events: auto; }
  #waiting h4 { margin: 0 0 8px; cursor: pointer; color: #ffd98a; }
  .wm { display: flex; height: 9px; border: 1px solid rgba(255,217,138,.35); }
  .wm i { display: block; height: 100%; min-width: 2px; }
  .wk { display: flex; justify-content: space-between; font-size: 9px; letter-spacing: .12em; color: var(--dim); margin: 5px 0 2px; }
  .wk span b { font-weight: 600; margin-left: 4px; }
  .wr { display: flex; align-items: center; gap: 8px; font-size: 11px; padding: 4px 0; border-top: 1px solid rgba(255,217,138,.14); cursor: pointer; color: #cfefff; }
  .wr:hover { background: rgba(255,217,138,.08); }
  .wr svg { flex: 0 0 auto; } .wr b { flex: 0 0 auto; color: var(--dim); font-weight: 500; text-transform: uppercase; font-size: 10px; letter-spacing: .1em; }
  .wr span { flex: 1 1 auto; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .wr em { flex: 0 0 auto; font-style: normal; font-size: 10px; letter-spacing: .08em; }
  #needs { flex: 0 0 auto; padding: 10px 12px; pointer-events: auto; display: none; }
  #needs h4 { margin: 0 0 4px; color: #ffe08a; }
  .nd { display: flex; align-items: baseline; gap: 8px; font-size: 11px; padding: 5px 0; border-top: 1px solid rgba(255,224,138,.16); cursor: pointer; color: #cfefff; }
  .nd:hover, .nd.sel { background: rgba(255,224,138,.1); }
  .nd a { flex: 0 0 auto; color: #ffe08a; text-decoration: none; border: 1px solid rgba(255,224,138,.5); padding: 1px 6px; letter-spacing: .06em; }
  .nd a:hover { background: #ffe08a; color: #04131c; }
  .nd span { flex: 1 1 auto; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  i.ci { flex: 0 0 auto; font-style: normal; font-size: 9px; letter-spacing: .08em; white-space: nowrap; }
  .nd em { flex: 0 0 auto; font-style: normal; font-size: 10px; letter-spacing: .08em; color: #ffe08a; }
  .agent.stuck .s { color: #ffb020; }
  #blocked h4 { margin: 0; cursor: pointer; color: #ff8fa3; white-space: normal; line-height: 1.6; }
  .bl { font-size: 11px; line-height: 1.45; padding: 5px 0; border-top: 1px solid rgba(255,51,85,.18); cursor: pointer; color: #cfefff; margin-top: 6px; }
  .bl b { color: var(--dim); font-weight: 500; margin-right: 6px; text-transform: uppercase; font-size: 10px; letter-spacing: .1em; }
  .bl small { display: block; color: #ff8fa3; font-size: 10px; letter-spacing: .06em; }
  .bl.you small { color: #ffe08a; } .bl:hover { background: rgba(255,51,85,.08); }
  #err { top: 50%; left: 50%; transform: translate(-50%,-50%); padding: 14px 18px; display: none; color: var(--warn); }
  .scan { position: absolute; inset: 0; pointer-events: none; opacity: .09;
    background: repeating-linear-gradient(0deg, transparent 0 2px, #000 2px 3px); }
  /* phone-sized frames: keep the scene, the counters and the controls */
  #tabs { display: none; }
  .wrap.narrow #roster, .wrap.narrow #leftcol, .wrap.narrow #feed, .wrap.narrow #hint, .wrap.narrow #clock, .wrap.narrow #legend { display: none; }
  /* phone: the side panels become one bottom sheet, picked from a row of tabs above the controls */
  .wrap.narrow #tabs { display: flex; left: 8px; right: 8px; bottom: calc(var(--bh, 92px) + 14px); pointer-events: auto; }
  #tabs button { flex: 1 1 0; min-width: 0; background: transparent; border: 0; border-left: 1px solid rgba(25,230,255,.2); color: var(--c); font: inherit; font-size: 10px;
    letter-spacing: .06em; padding: 10px 2px; cursor: pointer; white-space: nowrap; }
  #tabs button:first-child { border-left: 0; } #tabs button.on { background: rgba(25,230,255,.2); color: #fff; }
  #tabs b { font-weight: 500; margin-left: 4px; color: #ffe08a; } #tabs b:empty { display: none; }
  .wrap.narrow[data-sheet="agents"] #roster, .wrap.narrow[data-sheet="events"] #feed { display: block; }
  .wrap.narrow[data-sheet="needs"] #leftcol, .wrap.narrow[data-sheet="blocked"] #leftcol, .wrap.narrow[data-sheet="waiting"] #leftcol { display: block; }
  .wrap.narrow #roster, .wrap.narrow #leftcol, .wrap.narrow #feed { top: auto; left: 8px; right: 8px; width: auto; bottom: calc(var(--bh, 92px) + 58px); max-height: 52%; overflow-y: auto; pointer-events: auto; }
  .wrap.narrow[data-sheet="needs"] #leftcol > :not(#needs), .wrap.narrow[data-sheet="blocked"] #leftcol > :not(#blocked), .wrap.narrow[data-sheet="waiting"] #leftcol > :not(#waiting) { display: none !important; }
  .wrap.narrow #leftcol > div { background: rgba(2,8,18,.9); } .wrap.narrow #roster, .wrap.narrow #feed { background: rgba(2,8,18,.9); }
  .wrap.narrow #feed.less .ev:nth-child(n+4) { display: block; }
  .wrap.narrow .nd, .wrap.narrow .bl, .wrap.narrow .wr, .wrap.narrow .agent { padding-top: 8px; padding-bottom: 8px; }
  .wrap.narrow .nd a { padding: 4px 8px; }
  .wrap.narrow #top { top: 8px; left: 8px; right: 8px; gap: 6px; flex-wrap: wrap; }
  .wrap.narrow #brand { padding: 6px 10px; font-size: 12px; }
  .wrap.narrow .stat { min-width: 0; padding: 5px 10px; } .wrap.narrow .stat b { font-size: 16px; }
  .wrap.narrow #replay { left: 8px; right: 8px; bottom: 8px; transform: none; flex-wrap: wrap; justify-content: center; gap: 6px; white-space: normal; }
  .wrap.narrow #r-range { width: 130px; }
  .wrap.narrow #inspect { left: 8px; right: 8px; width: auto; bottom: calc(var(--bh, 92px) + 58px); background: rgba(2,8,18,.9); }
`;

export const HTML = `
<canvas id="scene"></canvas>
<div class="scan"></div>

<div id="top" class="hud">
  <div id="brand" class="panel">HERMES // GRID<small id="brand-sub">LIVE</small></div>
  <div id="stats" class="panel">
    <div class="stat"><b id="s-work">0</b><span>Working</span></div>
    <div class="stat"><b id="s-queue">0</b><span>Queued</span></div>
    <div class="stat warn"><b id="s-block">0</b><span>Blocked</span></div>
    <div class="stat merge"><b id="s-merge">0</b><span>To merge</span></div>
    <div class="stat ok"><b id="s-done">0</b><span>Done 24h</span></div>
  </div>
  <div id="clock" class="panel"><span id="c-time">--:--:--</span><small id="c-sync">SYNC…</small></div>
</div>

<div id="roster" class="hud panel"><h4>AGENTS · WHERE THEY ARE</h4><div id="agents"></div><h4 id="p-head" style="margin-top:14px;cursor:pointer;display:flex;gap:6px;align-items:center;white-space:nowrap" title="Switch between tokens and estimated dollars. Dollars are Hermes's estimate at list API prices, not what a subscription was billed."><span>CITY POWER · <span id="p-unit">TOKENS</span> 24H · <span id="p-total" style="color:#fff">0</span></span><span id="p-switch" style="margin-left:auto;border:1px solid rgba(25,230,255,.45);color:var(--c);padding:1px 6px;letter-spacing:.08em">$</span></h4><div id="power"></div><h4 style="margin-top:12px">BY APP</h4><div id="spend"></div></div>
<div id="leftcol" class="hud"><div id="needs" class="panel"></div><div id="blocked" class="panel"></div><div id="waiting" class="panel"></div></div>
<div id="feed" class="hud panel less"><h4 id="f-head" title="Show more or fewer events">▸ EVENT STREAM · LAST 3</h4><div id="events"></div></div>
<div id="inspect" class="hud panel"><div class="x" id="i-close">×</div><h4 id="i-kind">CARD</h4><div class="t" id="i-title"></div><div id="i-rows"></div></div>
<div id="replay" class="hud panel">
  <button id="v-toggle">STREET VIEW</button>
  <button id="r-toggle" title="Stop or start the camera turning on its own (Space)">STOP ROTATION</button>
  <button id="w-toggle" title="Dim and lower the buildings, enlarge the tickets">WORK LAYER</button>
  <span class="off" style="font-size:10px;letter-spacing:.2em;color:var(--dim)">REPLAY</span>
  <button class="off" id="r-24">LAST 24 H</button><button class="off" id="r-7d">LAST 7 DAYS</button>
  <button class="on" id="r-play">❚❚</button><input class="on" id="r-range" type="range" min="0" max="1000" value="0">
  <span class="on" id="r-time"></span><button class="on" id="r-live">BACK TO LIVE</button>
</div>
<div id="tabs" class="hud panel"><button data-s="needs">YOU<b id="t-needs"></b></button><button data-s="blocked">BLOCKED<b id="t-blocked"></b></button><button data-s="waiting">WAITING<b id="t-waiting"></b></button><button data-s="agents">AGENTS</button><button data-s="events">EVENTS</button></div>
<div id="hint" class="hud">DRAG TO ORBIT · SPACE STOPS ROTATION · CLICK A STACK, BUILDING OR CAR · V FOR STREET VIEW · IN STREET VIEW: DRAG TO LOOK, SCROLL FOR SPEED, SPACE TO STOP</div>
<div id="legend" class="hud panel">WORK LAYER · TALLER STACK = FURTHER ALONG · RED FLICKER = BLOCKED · DIAMOND = CI (GREEN PASS · AMBER RUNNING · RED FAIL) · AMBER EDGE = IN REVIEW · CRANE = IN PROGRESS</div>
<div id="err" class="hud panel"></div>
`;
