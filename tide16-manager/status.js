/* ============================================================
   TIDE16 Remote — STATUS page logic
   Read-only telemetry surface. Exercises every documented
   get_* endpoint and logs every raw notification.
   ============================================================ */

(function () {
  "use strict";

  const tide = new Tide16Client();
  const el = (id) => document.getElementById(id);

  const connDot = el("connDot");
  const connLabel = el("connLabel");
  const ipLabel = el("ipLabel");
  const statusLabel = el("statusLabel");

  tide.addEventListener("connecting", () => {
    connDot.className = "conn-dot";
    connLabel.textContent = "CONNECTING";
  });
  tide.addEventListener("connected", () => {
    connDot.className = "conn-dot up";
    connLabel.textContent = "ONLINE";
    loadAll();
  });
  tide.addEventListener("disconnected", () => {
    connDot.className = "conn-dot down";
    connLabel.textContent = "OFFLINE";
  });
  tide.addEventListener("error", () => {
    connDot.className = "conn-dot down";
    connLabel.textContent = "ERROR";
  });

  function yn(v) {
    const span = document.createElement("span");
    span.textContent = v ? "YES" : "NO";
    span.className = "v " + (v ? "yes" : "no");
    return span;
  }

  function setKV(id, text) {
    const node = el(id);
    if (node) node.textContent = text === undefined || text === null || text === "" ? "—" : text;
  }

  /* ---------- coordinator / ip ---------- */

  async function loadCoordinator() {
    try {
      const c = await tide.getCoordinatorStatus();
      setKV("stCoordinator", (c.data || "").toUpperCase());
      statusLabel.textContent = (c.data || "").toUpperCase();
    } catch (e) {}
    try {
      const ip = await tide.getIp();
      setKV("stIp", ip.data && ip.data.wired);
      ipLabel.textContent = (ip.data && ip.data.wired) || "—";
    } catch (e) {}
  }

  /* ---------- stream & decoder ---------- */

  function renderStream(data) {
    const grid = el("streamGrid");
    grid.innerHTML = "";
    const rows = [
      ["DECODER TYPE", data.decoder_type],
      ["STREAM TYPE", data.decoder_stream_type],
      ["PROC TYPE", data.decoder_stream_proc_type],
      ["SRC FORMAT", data.decoder_stream_src_format],
      ["CHANNEL CFG", data.channel_config],
      ["SAMPLE RATE", data.sample_rate],
      ["DEC SAMPLE RATE", data.dec_sample_rate],
      ["SPEAKER MAP", data.speakers_stream_map],
      ["ANALOG GAIN COMP", data.analog_gain_compensation],
    ];
    rows.forEach(([k, v]) => {
      const row = document.createElement("div");
      row.className = "kv";
      const kEl = document.createElement("span");
      kEl.className = "k";
      kEl.textContent = k;
      row.appendChild(kEl);
      if (typeof v === "boolean") {
        row.appendChild(yn(v));
      } else {
        const vEl = document.createElement("span");
        vEl.className = "v";
        vEl.textContent = (v === undefined || v === null || v === "") ? "—" : v;
        row.appendChild(vEl);
      }
      grid.appendChild(row);
    });
  }

  async function loadStream() {
    try {
      const s = await tide.getStreamProperties();
      renderStream(s.data || {});
    } catch (e) {}
  }

  /* ---------- dirac ---------- */

  async function loadDirac() {
    try {
      const d = await tide.getDiracState();
      const data = d.data || {};
      setKV("stDiracSlot", data.selected_slot);
      el("stDiracEnabled").replaceWith(labelledYn("stDiracEnabled", data.enabled));
      el("stDiracGain").replaceWith(labelledYn("stDiracGain", data.gain));
      el("stDiracDelay").replaceWith(labelledYn("stDiracDelay", data.delay));
      const note = el("stDiracNote");
      if (note) note.hidden = !!data.enabled;
    } catch (e) {}
    try {
      const m = await tide.getDiracMeasuringMode();
      el("stDiracMeasuring").replaceWith(labelledYn("stDiracMeasuring", m.data));
    } catch (e) {}
  }

  function labelledYn(id, val) {
    const span = document.createElement("span");
    span.id = id;
    span.className = "v " + (val ? "yes" : "no");
    span.textContent = val ? "YES" : "NO";
    return span;
  }

  /* ---------- speaker config ---------- */

  async function loadSpeakers() {
    try {
      const cfg = await tide.getSpeakerConfigNumber();
      setKV("stSpeakerConfig", cfg.data);
    } catch (e) {}

    try {
      const [speakers, names] = await Promise.all([
        tide.getOutputSpeakers(), tide.getCustomOutPortNames(),
      ]);
      const table = el("portTable");
      table.innerHTML = "";
      const spkData = speakers.data || {};
      const nameData = names.data || {};
      // The API only reports ports that are actively assigned a speaker
      // role — it silently omits anything off/unassigned. Render all 16
      // physical outputs explicitly so an inactive channel (e.g. one half
      // of a dual-preset setup like R900 vs LS60W on shared FL/FR roles)
      // is visibly confirmed OFF rather than just missing from the list.
      for (let i = 1; i <= 16; i++) {
        const portNum = String(i);
        const row = document.createElement("div");
        row.className = "port-row";
        const pn = document.createElement("span");
        pn.className = "pn";
        pn.textContent = "OUT " + portNum.padStart(2, "0");
        const pv = document.createElement("span");
        const assigned = spkData[portNum];
        if (assigned) {
          pv.className = "pv";
          const custom = nameData[portNum];
          pv.textContent = assigned + (custom ? `  (${custom})` : "");
        } else {
          pv.className = "pv pv-off";
          pv.textContent = "OFF / unassigned";
        }
        row.appendChild(pn);
        row.appendChild(pv);
        table.appendChild(row);
      }
    } catch (e) {}
  }

  /* ---------- meter table ---------- */

  async function pollMeterTable() {
    try {
      const rms = await tide.getRmsBlockDb();
      const outArr = (rms.data && rms.data.out) || [];
      const table = el("meterTable");
      table.innerHTML = "";
      outArr.forEach((c) => {
        const cell = document.createElement("div");
        cell.className = "meter-cell";
        const idxEl = document.createElement("span");
        idxEl.className = "mc-idx";
        idxEl.textContent = "OUT " + String(c.index).padStart(2, "0");
        const valEl = document.createElement("span");
        valEl.className = "mc-val";
        valEl.textContent = (c.val <= -120 ? "-∞" : c.val.toFixed(1));
        cell.appendChild(idxEl);
        cell.appendChild(valEl);
        table.appendChild(cell);
      });
    } catch (e) {}
    if (tide.connected) setTimeout(pollMeterTable, 500);
  }

  /* ---------- bluetooth ---------- */

  function renderBluetooth(data) {
    el("stBtPaired").replaceWith(labelledYn("stBtPaired", data.paired));
    const music = data.music || {};
    el("stBtPlaying").replaceWith(labelledYn("stBtPlaying", music.playing));
    // The Tide16 has been observed to leave stale title/artist data in place
    // even after playback stops (playing: false). Don't trust the API to
    // have cleared these — clear them ourselves when not playing so the
    // display doesn't show a "ghost" of the last track indefinitely.
    if (music.playing) {
      setKV("stBtTitle", music.title);
      setKV("stBtArtist", music.artist);
    } else {
      setKV("stBtTitle", "—");
      setKV("stBtArtist", "—");
    }
  }

  async function loadBluetooth() {
    try {
      const bt = await tide.getBluetoothStatus();
      renderBluetooth(bt.data || {});
    } catch (e) {}
  }

  /* ---------- raw event log ---------- */

  const MAX_LOG_LINES = 60;
  function logLine(text) {
    const logEl = el("eventLog");
    const line = document.createElement("div");
    line.className = "log-line";
    const now = new Date();
    const ts = now.toTimeString().slice(0, 8);
    line.innerHTML = `<span class="lt">[${ts}]</span> ${text}`;
    logEl.prepend(line);
    while (logEl.children.length > MAX_LOG_LINES) {
      logEl.removeChild(logEl.lastChild);
    }
  }

  tide.addEventListener("notification", (e) => {
    const msg = e.detail;
    let summary;
    try {
      summary = JSON.stringify(msg.value !== undefined ? msg.value : (msg.data !== undefined ? msg.data : msg));
    } catch (err) {
      summary = "(unserializable)";
    }
    logLine(`${msg.notification} ${summary}`.slice(0, 240));
  });

  /* re-run the relevant loader whenever a related notification arrives,
     so the status page stays live without full polling of everything */
  tide.addEventListener("notif:dirac_state", loadDirac);
  tide.addEventListener("notif:dirac_measurement_mode", loadDirac);
  tide.addEventListener("notif:stream_changes", loadStream);
  tide.addEventListener("notif:bluetooth_status", loadBluetooth);
  tide.addEventListener("notif:output_port_name_change", loadSpeakers);
  tide.addEventListener("notif:coordinator_status", loadCoordinator);

  /* ---------- initial load ---------- */

  function loadAll() {
    loadCoordinator();
    loadStream();
    loadDirac();
    loadSpeakers();
    loadBluetooth();
    pollMeterTable();
    logLine("connected — status page live");
  }

  tide16WireHostDrawer(tide);
  tide16WireThemeToggle();
  tide.connect();
})();
