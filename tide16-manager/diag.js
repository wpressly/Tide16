/* ============================================================
   TIDE16 Remote — DIAGNOSTICS page logic
   Rule-based troubleshooting with a focus on Atmos / overhead
   (height) channels. Uses the shared Tide16Client, so it connects
   to the same host as the Control and Status pages automatically.
   ============================================================ */

(function () {
  "use strict";

  const tide = new Tide16Client();
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

  const SILENT_DB = -60;          // below this an output is treated as silent
  const HEIGHT_KEY = "tide16_height_overrides";

  // Every documented read-only endpoint, in diagnostic order.
  const DIAG = [
    "poll", "get_coordinator_status", "get_ip", "get_source", "get_source_names", "get_hidden_sources",
    "get_volume_db", "get_mute", "get_stream_properties", "get_speaker_config_number", "get_output_speakers",
    "get_custom_out_port_names", "get_current_preset_index", "get_all_presets", "get_current_preset",
    "get_all_scenes", "get_dirac_state", "get_dirac_measuring_mode", "get_bluetooth_status", "get_rms_block_db",
  ];

  let results = {};
  let notifications = [];
  let logLines = [];
  let captures = [];
  let lastStream = null;
  let speakers = {};
  let customNames = {};
  let peaks = {};
  let meterTimer = null;
  let lastFindings = [];
  let diagRunning = false;

  /* ---------- height channel identification ---------- */

  // Matches common height role names: TFL/TFR/TML/TMR/TRL/TRR, FHL/FHR, RHL/RHR,
  // VHL/VHR, "Top …", "Height …", "Ceiling", "Overhead".
  const HEIGHT_RE = /\b(t[fmr][lr]|t[fmr]|[fr]h[lr]|vh[lr]|top|height|heights|ceiling|overhead|atmos)\b|^(t[fmr][lr]|[fr]h[lr])\d*$/i;

  function loadOverrides() {
    try { return JSON.parse(localStorage.getItem(HEIGHT_KEY) || "{}"); } catch (e) { return {}; }
  }
  function saveOverrides(o) {
    try { localStorage.setItem(HEIGHT_KEY, JSON.stringify(o)); } catch (e) {}
  }
  let overrides = loadOverrides();

  function portName(port) {
    const p = String(port);
    const role = speakers[p] || "";
    const custom = customNames[p] || "";
    return role && custom ? `${role} (${custom})` : role || custom || "";
  }
  function isHeight(port) {
    const p = String(port);
    if (p in overrides) return overrides[p];
    return HEIGHT_RE.test(speakers[p] || "") || HEIGHT_RE.test(customNames[p] || "");
  }
  function isAssigned(port) { return !!speakers[String(port)]; }

  function layoutHeights() {
    const layout = val("get_speaker_config_number");
    if (!layout) return null;
    const parts = String(layout).split(".").map((n) => parseInt(n, 10));
    return parts.length >= 3 && !isNaN(parts[2]) ? parts[2] : 0;
  }

  /* ---------- connection ---------- */

  tide.addEventListener("connecting", (e) => {
    $("connDot").className = "conn-dot";
    $("connLabel").textContent = "CONNECTING";
    log("sys", "opening " + ((e.detail && e.detail.url) || ""));
  });
  tide.addEventListener("connected", () => {
    $("connDot").className = "conn-dot up";
    $("connLabel").textContent = "ONLINE";
    setButtons(true);
    log("sys", "connected — running diagnostic");
    runDiag();
  });
  tide.addEventListener("disconnected", () => {
    $("connDot").className = "conn-dot down";
    $("connLabel").textContent = "OFFLINE";
    setButtons(false);
    stopMeters();
    log("er", "socket closed — reconnecting automatically");
    if (!Object.keys(results).length) renderFindings([connFailFinding()]);
  });
  tide.addEventListener("error", () => {
    $("connDot").className = "conn-dot down";
    $("connLabel").textContent = "ERROR";
    log("er", "socket error");
  });

  tide.addEventListener("response", (e) => {
    const m = e.detail;
    if (/get_rms_block/.test(m.req) && $("hideMeter").checked) { logLines.push(stamp() + " RX " + JSON.stringify(m)); return; }
    log(m.status === "ERROR" ? "er" : "rx", "RX " + JSON.stringify(m));
  });
  tide.addEventListener("notification", (e) => {
    const m = e.detail;
    notifications.push(Object.assign({ t: new Date().toISOString() }, m));
    log("nt", "NOTIFY " + JSON.stringify(m));
    if (m.notification === "stream_changes") {
      lastStream = Object.assign({}, lastStream || {}, m.data || {});
      renderStream();
    }
    if (m.notification === "coordinator_status") $("statusLabel").textContent = String(m.value || "").toUpperCase();
  });

  function setButtons(on) {
    ["btnDiag", "btnCapture", "btnSend"].forEach((b) => { $(b).disabled = !on; });
  }
  function connFailFinding() {
    return { lvl: "bad", t: "CAN'T REACH THE TIDE16", d:
      `Trying ws://${tide.host}:5555. Check that the front panel says “ready”, that the address under ⚙ is right (press the middle encoder on the Tide16 to show its IP), and that nothing between this device and the Tide16 blocks TCP port 5555. If this page is served over https, the browser will block a plain ws:// connection.` };
  }

  /* ---------- request wrapper (never throws; records timing) ---------- */

  async function req(endpoint, params) {
    params = params || {};
    const line = "TX " + JSON.stringify(Object.assign({ endpoint }, params));
    if (/get_rms_block/.test(endpoint) && $("hideMeter").checked) logLines.push(stamp() + " " + line);
    else log("tx", line);
    const t0 = performance.now();
    try {
      const r = await tide.request(endpoint, params);
      return Object.assign({}, r, { _ms: Math.round(performance.now() - t0) });
    } catch (e) {
      const status = /timeout/i.test(e.message) ? "TIMEOUT" : "NOT_CONNECTED";
      log("er", `${status} ${endpoint}`);
      return { req: endpoint, status, _ms: Math.round(performance.now() - t0) };
    }
  }
  function val(ep) { const r = results[ep]; return r && r.status === "OK" ? r.data : undefined; }

  /* ---------- full diagnostic ---------- */

  async function runDiag() {
    if (diagRunning) return;
    diagRunning = true;
    $("btnDiag").disabled = true;
    results = {};
    $("resTbl").innerHTML = "";
    for (const ep of DIAG) {
      const r = await req(ep);
      results[ep] = r;
      const row = document.createElement("div");
      row.className = "port-row";
      row.innerHTML = `<span class="pv diag-ep">${esc(ep)}</span><span class="diag-pill ${esc(r.status)}">${esc(r.status)}</span><span class="pn diag-ms">${r._ms} ms</span>`;
      $("resTbl").appendChild(row);
    }
    if (val("get_stream_properties")) lastStream = Object.assign({}, val("get_stream_properties"));
    speakers = val("get_output_speakers") || {};
    customNames = val("get_custom_out_port_names") || {};
    const ip = val("get_ip");
    $("ipLabel").textContent = (ip && ip.wired) || tide.host;
    $("statusLabel").textContent = String(val("get_coordinator_status") || "—").toUpperCase();
    $("rawAll").textContent = JSON.stringify(results, null, 2);
    $("presetKeys").textContent = relevantKeys();
    renderState();
    renderStream();
    buildMeters();
    updateMeters(val("get_rms_block_db"));
    renderFindings(analyze());
    $("diagTime").textContent = "Last diagnostic: " + new Date().toLocaleTimeString();
    $("btnExport").disabled = false;
    $("btnDiag").disabled = !tide.connected;
    diagRunning = false;
  }

  /* ---------- capture during playback ---------- */

  async function capture() {
    $("btnCapture").disabled = true;
    $("btnCapture").textContent = "CAPTURING…";
    const snap = { t: new Date().toISOString(), samples: [] };
    log("sys", "capturing stream + output levels for ~5 s");
    const s = await req("get_stream_properties");
    snap.stream = s.data;
    for (let i = 0; i < 20; i++) {
      const r = await req("get_rms_block_db");
      if (r.data) { snap.samples.push(r.data); updateMeters(r.data); }
      await new Promise((res) => setTimeout(res, 250));
    }
    captures.push(snap);
    if (snap.stream) { lastStream = Object.assign({}, snap.stream); renderStream(); }
    renderFindings(analyze());
    $("btnCapture").textContent = "CAPTURE DURING PLAYBACK";
    $("btnCapture").disabled = !tide.connected;
    $("btnExport").disabled = false;
    toast("Capture complete — findings updated");
  }

  /* ---------- rendering ---------- */

  function kvGrid(id, rows) {
    $(id).innerHTML = rows.map(([k, v]) => {
      let cls = "v", text = v;
      if (typeof v === "boolean") { cls += v ? " yes" : " no"; text = v ? "YES" : "NO"; }
      if (v === undefined || v === null || v === "") text = "—";
      if (typeof text === "object") text = JSON.stringify(text);
      return `<div class="kv"><span class="k">${esc(k)}</span><span class="${cls}">${esc(text)}</span></div>`;
    }).join("");
  }

  function renderState() {
    const names = val("get_source_names") || {};
    const src = val("get_source");
    const presets = val("get_all_presets");
    const pidx = val("get_current_preset_index");
    const pname = Array.isArray(presets) ? (presets.find((p) => p.id === pidx) || {}).name : "";
    const dirac = val("get_dirac_state") || {};
    const hidden = Object.entries(val("get_hidden_sources") || {}).filter(([, v]) => v).map(([k]) => k);
    kvGrid("stateGrid", [
      ["COORDINATOR", String(val("get_coordinator_status") || "").toUpperCase()],
      ["SOURCE", src ? `${src}${names[src] ? ` (${names[src]})` : ""}` : ""],
      ["VOLUME", val("get_volume_db") !== undefined ? val("get_volume_db") + " dB" : ""],
      ["MUTED", val("get_mute")],
      ["SPEAKER LAYOUT", val("get_speaker_config_number")],
      ["PRESET", pidx !== undefined ? `${pidx}${pname ? ` — ${pname}` : ""}` : ""],
      ["DIRAC SLOT", dirac.selected_slot],
      ["DIRAC PROCESSING", dirac.enabled],
      ["DIRAC MEASURING", val("get_dirac_measuring_mode")],
      ["HIDDEN SOURCES", hidden.join(", ") || "none"],
    ]);
  }

  function renderStream() {
    if (!lastStream) return;
    const s = lastStream;
    const known = [
      ["DECODER TYPE", s.decoder_type], ["STREAM TYPE", s.decoder_stream_type],
      ["PROC TYPE", s.decoder_stream_proc_type], ["SRC FORMAT", s.decoder_stream_src_format],
      ["CHANNEL CFG", s.channel_config], ["SAMPLE RATE", s.sample_rate],
      ["DEC SAMPLE RATE", s.dec_sample_rate], ["SPEAKER MAP", s.speakers_stream_map],
      ["BITSTREAM", s.is_bitstream], ["ANALOG GAIN COMP", s.analog_gain_compensation],
    ];
    const extra = Object.entries(s).filter(([k]) => !["decoder_type", "decoder_stream_type", "decoder_stream_proc_type",
      "decoder_stream_src_format", "channel_config", "sample_rate", "dec_sample_rate", "speakers_stream_map",
      "is_bitstream", "analog_gain_compensation"].includes(k)).map(([k, v]) => [k.toUpperCase(), v]);
    kvGrid("streamGrid", known.concat(extra));
  }

  function buildMeters() {
    const grid = $("meters");
    grid.innerHTML = "";
    for (let i = 1; i <= 16; i++) {
      const tile = document.createElement("button");
      tile.type = "button";
      tile.id = "m" + i;
      tile.className = "diag-meter" + (isHeight(i) ? " height" : "") + (isAssigned(i) ? "" : " off");
      tile.title = "Tap to mark/unmark as a height output";
      tile.innerHTML =
        `<span class="dm-name">OUT ${String(i).padStart(2, "0")}${isHeight(i) ? " ▲" : ""}</span>` +
        `<span class="dm-role">${esc(portName(i) || "OFF")}</span>` +
        `<span class="dm-val" id="mv${i}">—</span>` +
        `<span class="dm-bar"><i id="mb${i}"></i></span>` +
        `<span class="dm-peak" id="mp${i}">peak —</span>`;
      tile.addEventListener("click", () => {
        overrides[String(i)] = !isHeight(i);
        saveOverrides(overrides);
        buildMeters();
        refreshPeakDisplay();
        if (Object.keys(results).length) renderFindings(analyze());
      });
      grid.appendChild(tile);
    }
    $("hsLayout").textContent = val("get_speaker_config_number") || "—";
    const hOuts = heightPorts();
    $("hsCount").textContent = hOuts.length ? hOuts.map((p) => "OUT" + p).join(" ") : "none found";
  }

  function heightPorts() {
    const out = [];
    for (let i = 1; i <= 16; i++) if (isHeight(i)) out.push(i);
    return out;
  }

  // Normalises the meter index to a 1–16 port number (handles 0- or 1-based payloads).
  function portsFrom(data) {
    const arr = (data && data.out) || [];
    const zeroBased = arr.some((o) => Number(o.index) === 0);
    return arr.map((o) => ({ port: Number(o.index) + (zeroBased ? 1 : 0), db: Number(o.val) }));
  }

  function updateMeters(data) {
    for (const { port, db } of portsFrom(data)) {
      if (!$("mv" + port) || !isFinite(db)) continue;
      peaks[port] = Math.max(peaks[port] !== undefined ? peaks[port] : -200, db);
      $("mv" + port).textContent = db <= -120 ? "-∞" : db.toFixed(1) + " dB";
      $("mb" + port).style.width = Math.max(0, Math.min(100, ((db + 90) / 90) * 100)) + "%";
      $("m" + port).classList.toggle("live", db > SILENT_DB);
    }
    refreshPeakDisplay();
  }

  function refreshPeakDisplay() {
    let bed = -200, hgt = -200;
    for (let i = 1; i <= 16; i++) {
      const p = peaks[i];
      if (p === undefined) continue;
      if ($("mp" + i)) $("mp" + i).textContent = "peak " + (p <= -120 ? "-∞" : p.toFixed(1));
      if (!isAssigned(i) && !isHeight(i)) continue;
      if (isHeight(i)) hgt = Math.max(hgt, p); else bed = Math.max(bed, p);
    }
    $("hsBed").textContent = bed > -200 ? bed.toFixed(1) + " dB" : "—";
    $("hsHeight").textContent = hgt > -200 ? hgt.toFixed(1) + " dB" : "—";
    $("hsHeight").className = "v " + (hgt > SILENT_DB ? "yes" : bed > SILENT_DB ? "diag-bad" : "");
  }

  function startMeters() {
    stopMeters();
    meterTimer = setInterval(async () => { const r = await req("get_rms_block_db"); updateMeters(r.data); }, 200);
  }
  function stopMeters() {
    if (meterTimer) clearInterval(meterTimer);
    meterTimer = null;
    if ($("meterOn")) $("meterOn").checked = false;
  }

  /* ---------- preset / scene key search ---------- */

  const KEY_RE = /dolby|atmos|dts|upmix|neural|bitstream|height|top|joc|truehd|center_spread|dialog|virtual|bass_man|crossover|downmix|speaker|channel|level|trim|delay|mute|gain/i;
  function walk(obj, path, out) {
    if (obj && typeof obj === "object") {
      for (const [k, v] of Object.entries(obj)) walk(v, path ? `${path}.${k}` : k, out);
    } else if (KEY_RE.test(path)) {
      out.push(`${path} = ${JSON.stringify(obj)}`);
    }
  }
  function relevantKeys() {
    const out = [];
    walk(val("get_current_preset"), "preset", out);
    walk(val("get_all_scenes"), "scenes", out);
    return out.length ? out.join("\n") : "No matching keys — see RAW RESPONSES.";
  }
  function upmixerHints() {
    const out = [];
    walk(val("get_current_preset"), "preset", out);
    walk(val("get_all_scenes"), "scenes", out);
    return out.filter((l) => /upmix|neural|dolby_surround|dsu/i.test(l));
  }
  // Flat list of [path, value] for numeric/boolean settings whose path mentions a height channel.
  function heightSettings() {
    const out = [];
    walk(val("get_current_preset"), "preset", out);
    return out.filter((l) => /\b(t[fmr][lr]|top|height|[fr]h[lr]|vh[lr])\b/i.test(l.replace(/[._\[\]]/g, " ")));
  }

  /* ---------- analysis ---------- */

  function analyze() {
    const F = [];
    const add = (lvl, t, d) => F.push({ lvl, t, d });

    // --- basic health ---
    const failed = Object.entries(results).filter(([, r]) => r.status !== "OK");
    if (failed.length) add("warn", `${failed.length} REQUEST(S) DID NOT RETURN OK`,
      failed.map(([k, r]) => `${k}: ${r.status}`).join(", ") + ". A timeout on poll means the processor isn’t answering the API; an ERROR on a get_ request may mean the firmware doesn’t support it.");
    const pollMs = results.poll && results.poll._ms;
    if (results.poll && results.poll.status === "OK" && pollMs > 500) add("warn", "SLOW API RESPONSE", `poll took ${pollMs} ms. It's normally well under 100 ms on a wired network.`);

    const coord = val("get_coordinator_status");
    if (coord && coord !== "ready") add("bad", "PROCESSOR NOT READY", `Status is “${coord}”. Nothing will decode until it says ready. Wait, or power-cycle it if it stays like this.`);
    if (val("get_dirac_measuring_mode") === true) add("bad", "DIRAC MEASUREMENT IN PROGRESS", "Playback and control aren't reliable during a Dirac measurement. Finish or cancel it in Dirac Live.");
    if (val("get_mute") === true) add("warn", "OUTPUT IS MUTED", "Send {\"endpoint\":\"set_mute\",\"value\":false} from the request console.");
    const vol = val("get_volume_db");
    if (typeof vol === "number" && vol < -70) add("warn", "VOLUME VERY LOW", `Master volume is ${vol} dB.`);

    const src = val("get_source");
    if (src && !/^hdmi|arc_earc/.test(src)) add("bad", "THIS INPUT CAN'T CARRY ATMOS", `Source is “${src}”. Dolby TrueHD and DD+ Atmos only arrive over HDMI 1–3 or ARC/eARC. S/PDIF, Toslink, USB, analog and Bluetooth can't carry them.`);
    if (src === "arc_earc") add("info", "USING ARC/eARC", "TrueHD Atmos needs eARC; plain ARC only carries DD+ Atmos. On the TV, check eARC is on and the audio output is set to Bitstream, Passthrough or Auto (not PCM). The TV app itself also has to output Atmos.");

    // --- layout & height routing ---
    const layout = val("get_speaker_config_number");
    const lh = layoutHeights();
    const hp = heightPorts();
    if (layout !== undefined) {
      if (!lh) add("bad", "NO HEIGHT CHANNELS IN THE SPEAKER LAYOUT", `The layout is ${layout}. With no heights configured, Atmos overhead objects get folded into the floor speakers. Set a x.x.2, x.x.4 or x.x.6 layout in Device Console.`);
      else if (hp.length === 0) add("bad", "LAYOUT HAS HEIGHTS, BUT NO OUTPUT IS ASSIGNED TO ONE", `The layout is ${layout} (${lh} heights), but none of the 16 outputs is assigned a height role. Outputs: ${JSON.stringify(speakers)}. Check output routing in Device Console. If your height outputs use unusual names, tap their tiles in the monitor to mark them.`);
      else if (hp.length < lh) add("warn", "FEWER HEIGHT OUTPUTS THAN THE LAYOUT EXPECTS", `The layout is ${layout} (${lh} heights), but only ${hp.length} output(s) look like heights: ${hp.map((p) => `OUT${p} ${portName(p)}`).join(", ")}. The missing height role(s) have no physical output.`);
      else add("ok", "HEIGHT OUTPUTS ARE ASSIGNED", `The layout is ${layout}. Height outputs: ${hp.map((p) => `OUT${p} ${portName(p)}`).join(", ")}.`);
    }

    // --- incoming stream ---
    const s = lastStream;
    let streamIsAtmos = false, streamIsPcm = false;
    if (s) {
      const blob = Object.values(s).join(" ").toLowerCase();
      const rate = s.sample_rate !== undefined ? s.sample_rate : s.dec_sample_rate;
      if (!rate || rate === "0" || /none|no signal|unknown/.test(String(rate)))
        add("bad", "NO AUDIO STREAM LOCKED", `Sample rate reads “${rate === undefined ? "empty" : rate}”, so no audio is arriving. Start playback, then check the HDMI connection: cable, the source's audio output setting, and the HDMI port or eARC.`);
      streamIsAtmos = /atmos|joc|oamd/.test(blob);
      const dolby = /dolby|truehd|true hd|dd\+|ddp|e-?ac-?3|\bac-?3\b|\bmat\b/.test(blob);
      streamIsPcm = /pcm/.test(blob) || s.is_bitstream === false;
      const dts = /dts/.test(blob);
      if (streamIsAtmos) add("ok", "ATMOS IS BEING DECODED", `decoder “${s.decoder_type || "?"}”, stream “${s.decoder_stream_type || "?"}”, src “${s.decoder_stream_src_format || "?"}”, channels “${s.channel_config || "?"}”.`);
      else if (dolby) add("warn", "DOLBY STREAM WITHOUT ATMOS", `The Tide16 sees Dolby (${s.decoder_stream_type || s.decoder_type}) but no Atmos metadata, so heights only play if the upmixer is on. Usual causes: the track isn't Atmos, a DD+ 5.1 or 7.1 track is selected, or the TV is on ARC instead of eARC.`);
      else if (dts) add("info", "DTS STREAM", "DTS is arriving, not Dolby. If you expected Atmos, pick the Atmos track on the player.");
      else if (streamIsPcm) add("bad", "RECEIVING PCM, NOT A BITSTREAM", `The source is decoding the audio itself and sending PCM (${s.channel_config || "?"}), which drops Atmos. Set the player, TV or streamer to Bitstream, Passthrough or Auto (not PCM/LPCM). On Blu-ray players, turn off secondary audio and menu-sound mixing. On Apple TV, check the Audio Format setting.`);
      if (!streamIsAtmos && lh) {
        const up = upmixerHints();
        add("info", "HEIGHTS NEED ATMOS OR THE UPMIXER", "With a non-Atmos stream, heights only get signal if the upmixer (Dolby Surround or Neural:X) is on. " +
          (up.length ? "Upmixer-related settings found: " + up.slice(0, 6).join("; ") : "No upmixer key was found in the preset or scenes. Check the upmix mode in Device Console."));
      }
      if (s.speakers_stream_map && lh && !/\b(t[fmr][lr]|top|height|[fr]h[lr]|vh[lr])\b/i.test(String(s.speakers_stream_map).replace(/[_,;:]/g, " ")))
        add("warn", "STREAM SPEAKER MAP HAS NO HEIGHT ROLES", `The decoder's speaker map is “${s.speakers_stream_map}”, with no height roles. The decoder is rendering to a floor-only layout.`);
    } else add("info", "NO STREAM DATA YET", "Start playback, then press CAPTURE DURING PLAYBACK.");

    // --- height level settings in the preset ---
    const hs = heightSettings().filter((l) => /mute.*true|=\s*-(?:[4-9]\d|1\d\d)(?:\.\d+)?$/i.test(l));
    if (hs.length) add("warn", "HEIGHT CHANNEL MUTED OR TURNED WAY DOWN IN THE PRESET", hs.slice(0, 8).join("; "));

    // --- capture analysis ---
    const last = captures[captures.length - 1];
    if (last && last.samples.length) {
      const pk = {};
      last.samples.forEach((smp) => portsFrom(smp).forEach(({ port, db }) => { pk[port] = Math.max(pk[port] !== undefined ? pk[port] : -200, db); }));
      const bedActive = Object.keys(pk).filter((p) => !isHeight(p) && pk[p] > SILENT_DB);
      const hActive = hp.filter((p) => pk[p] > SILENT_DB);
      const hSilent = hp.filter((p) => !(pk[p] > SILENT_DB));
      const fmt = (ps) => ps.map((p) => `OUT${p} ${portName(p)} ${pk[p] !== undefined ? pk[p].toFixed(1) : "?"} dB`).join(", ");
      if (!bedActive.length && !hActive.length)
        add("bad", "NO SIGNAL ON ANY OUTPUT DURING CAPTURE", `Every output stayed below ${SILENT_DB} dB. Either nothing was playing, no stream was locked, or mute, volume or the preset silenced the outputs.`);
      else if (hp.length && !hActive.length)
        add("bad", "FLOOR SPEAKERS PLAYING, HEIGHTS SILENT", `${bedActive.length} floor output(s) had signal, but the height outputs stayed below ${SILENT_DB} dB: ${fmt(hp)}. ` +
          (streamIsAtmos ? "The stream is Atmos, so suspect routing: the height roles' output assignment, level trims or mutes in the preset, or a Dirac filter calibrated without heights (try turning Dirac off from the console)."
                         : "The stream isn't Atmos. Play a known Atmos title, or turn on the upmixer, and capture again."));
      else if (hSilent.length)
        add("warn", "SOME HEIGHT OUTPUTS SILENT", `Playing: ${fmt(hActive)}. Silent: ${fmt(hSilent)}. Check routing and trims for the silent ones. Some Atmos content also only uses certain heights at certain moments, so capture again in a busy overhead scene.`);
      else if (hActive.length)
        add("ok", "THE TIDE16 IS SENDING SIGNAL TO THE HEIGHT OUTPUTS", `${fmt(hActive)}. If you still hear nothing overhead, the fault is after the Tide16: the amp channels feeding the heights (power, input selection, gain), the cables from those Tide16 outputs, the amp-to-speaker wiring, or the speakers themselves. Swap one height cable onto a working floor amp channel to narrow it down.`);
    } else if (Object.keys(results).length) add("info", "NO PLAYBACK CAPTURE YET", "Play a known Atmos scene (rain, flyovers or a test trailer), then press CAPTURE DURING PLAYBACK.");

    // --- misc ---
    const presets = val("get_all_presets");
    if (Array.isArray(presets) && presets.length && !presets.some((p) => p.name))
      add("info", "PRESETS ARE UNNAMED", `Every preset slot is unnamed. Make sure the active slot (${val("get_current_preset_index")}) holds the configuration that has your heights.`);

    return F.length ? F : [{ lvl: "ok", t: "NO PROBLEMS DETECTED", d: "Everything read back as expected." }];
  }

  function renderFindings(F) {
    lastFindings = F;
    const order = { bad: 0, warn: 1, info: 2, ok: 3 };
    $("findings").innerHTML = F.slice().sort((a, b) => order[a.lvl] - order[b.lvl])
      .map((f) => `<div class="diag-finding ${f.lvl}"><b>${esc(f.t)}</b><span>${esc(f.d)}</span></div>`).join("");
  }

  /* ---------- log ---------- */

  function stamp() {
    const d = new Date();
    return d.toTimeString().slice(0, 8) + "." + String(d.getMilliseconds()).padStart(3, "0");
  }
  function log(cls, text) {
    const line = stamp() + " " + text;
    logLines.push(line);
    if (logLines.length > 5000) logLines.splice(0, logLines.length - 5000);
    const box = $("log");
    if (!box) return;
    const div = document.createElement("div");
    div.className = "dl-" + cls;
    div.textContent = line;
    box.appendChild(div);
    while (box.childNodes.length > 600) box.removeChild(box.firstChild);
    box.scrollTop = box.scrollHeight;
  }

  /* ---------- export ---------- */

  function exportReport() {
    const report = {
      generated: new Date().toISOString(), host: tide.host, userAgent: navigator.userAgent,
      heightOverrides: overrides, findings: lastFindings, results, captures, notifications, log: logLines,
    };
    const blob = new Blob([JSON.stringify(report, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `tide16-report-${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  /* ---------- toast ---------- */

  let toastTimer = null;
  function toast(msg, err) {
    const t = $("toast");
    if (!t) return;
    t.textContent = msg;
    t.className = "toast show" + (err ? " err" : "");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.className = "toast"; }, 2200);
  }

  /* ---------- wiring ---------- */

  document.addEventListener("DOMContentLoaded", () => {
    buildMeters();
    $("btnDiag").addEventListener("click", runDiag);
    $("btnCapture").addEventListener("click", capture);
    $("btnExport").addEventListener("click", exportReport);
    $("btnClear").addEventListener("click", () => { $("log").innerHTML = ""; });
    $("btnResetPeaks").addEventListener("click", () => {
      peaks = {};
      for (let i = 1; i <= 16; i++) if ($("mp" + i)) $("mp" + i).textContent = "peak —";
      refreshPeakDisplay();
    });
    $("meterOn").addEventListener("change", (e) => { if (e.target.checked) startMeters(); else stopMeters(); });
    $("tpl").addEventListener("change", (e) => { if (e.target.value) $("raw").value = e.target.value; e.target.value = ""; });
    $("btnSend").addEventListener("click", async () => {
      let obj;
      try { obj = JSON.parse($("raw").value); } catch (e) { toast("Invalid JSON: " + e.message, true); return; }
      if (!obj.endpoint) { toast("Request needs an \"endpoint\" key", true); return; }
      if (/^(reboot|shutdown)$/.test(obj.endpoint) && !confirm(`Really send ${obj.endpoint} to the Tide16?`)) return;
      const endpoint = obj.endpoint;
      delete obj.endpoint;
      const r = await req(endpoint, obj);
      toast(`${endpoint}: ${r.status}`, r.status !== "OK");
      if (endpoint === "get_stream_properties" && r.data) { lastStream = Object.assign({}, r.data); renderStream(); }
    });
  });

  tide16WireHostDrawer(tide);
  tide16WireThemeToggle();
  tide.connect();
})();
