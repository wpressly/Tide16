/* ============================================================
   TIDE16 WebSocket client
   Wraps the request/response/notification protocol described at
   ws://<host>:5555 into a small event-driven API.
   ============================================================ */

(function (global) {
  "use strict";

  const DEFAULT_HOST_KEY = "tide16_host";
  const DEFAULT_PORT = 5555;

  function getStoredHost() {
    try {
      return localStorage.getItem(DEFAULT_HOST_KEY) || "minidsp-tide.local";
    } catch (e) {
      return "minidsp-tide.local";
    }
  }

  function setStoredHost(host) {
    try { localStorage.setItem(DEFAULT_HOST_KEY, host); } catch (e) {}
  }

  class Tide16Client extends EventTarget {
    constructor() {
      super();
      this.ws = null;
      this.connected = false;
      this.host = getStoredHost();
      this.port = DEFAULT_PORT;
      this._reqId = 0;
      this._pending = new Map(); // not strictly needed (API has no id field) but kept for future-proofing
      this._reconnectTimer = null;
      this._reconnectDelay = 1500;
    }

    setHost(host) {
      this.host = host;
      setStoredHost(host);
      this.reconnect();
    }

    connect() {
      if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
        return;
      }
      const url = `ws://${this.host}:${this.port}`;
      this._emit("connecting", { url });
      try {
        this.ws = new WebSocket(url);
      } catch (err) {
        this._emit("error", { error: String(err) });
        this._scheduleReconnect();
        return;
      }

      this.ws.onopen = () => {
        this.connected = true;
        this._reconnectDelay = 1500;
        this._emit("connected", {});
      };

      this.ws.onclose = () => {
        this.connected = false;
        this._emit("disconnected", {});
        this._scheduleReconnect();
      };

      this.ws.onerror = (e) => {
        this._emit("error", { error: "socket error" });
      };

      this.ws.onmessage = (evt) => {
        let msg;
        try {
          msg = JSON.parse(evt.data);
        } catch (e) {
          return;
        }
        if (msg.notification) {
          this._emit("notification", msg);
          this._emit("notif:" + msg.notification, msg);
        } else if (msg.req) {
          this._emit("response", msg);
          this._emit("resp:" + msg.req, msg);
        }
      };
    }

    reconnect() {
      if (this.ws) {
        try { this.ws.close(); } catch (e) {}
      }
      this._reconnectTimer && clearTimeout(this._reconnectTimer);
      this.connect();
    }

    _scheduleReconnect() {
      this._reconnectTimer && clearTimeout(this._reconnectTimer);
      this._reconnectTimer = setTimeout(() => {
        this.connect();
      }, this._reconnectDelay);
      this._reconnectDelay = Math.min(this._reconnectDelay * 1.5, 15000);
    }

    _emit(type, detail) {
      this.dispatchEvent(new CustomEvent(type, { detail }));
    }

    /** Fire-and-listen: send a request, resolve with the matching response (one-shot). */
    request(endpoint, params = {}) {
      return new Promise((resolve, reject) => {
        if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
          reject(new Error("not connected"));
          return;
        }
        const onResp = (evt) => {
          this.removeEventListener("resp:" + endpoint, onResp);
          clearTimeout(timer);
          resolve(evt.detail);
        };
        const timer = setTimeout(() => {
          this.removeEventListener("resp:" + endpoint, onResp);
          reject(new Error("timeout waiting for " + endpoint));
        }, 5000);
        this.addEventListener("resp:" + endpoint, onResp);
        this.ws.send(JSON.stringify(Object.assign({ endpoint }, params)));
      });
    }

    /* ---------- Convenience wrappers for every documented endpoint ---------- */

    // Volume & mute
    getVolume() { return this.request("get_volume"); }
    getVolumeDb() { return this.request("get_volume_db"); }
    setVolumeDb(value) { return this.request("set_volume_db", { value }); }
    getMute() { return this.request("get_mute"); }
    setMute(value) { return this.request("set_mute", { value }); }

    // Sources
    getSource() { return this.request("get_source"); }
    setSource(value) { return this.request("set_source", { value }); }
    getSourceNames() { return this.request("get_source_names"); }
    getHiddenSources() { return this.request("get_hidden_sources"); }

    // Presets & scenes
    getCurrentPresetIndex() { return this.request("get_current_preset_index"); }
    getCurrentPreset() { return this.request("get_current_preset"); }
    getAllPresets() { return this.request("get_all_presets"); }
    setPreset(id) { return this.request("set_preset", { id }); }
    getAllScenes() { return this.request("get_all_scenes"); }
    setScene(index) { return this.request("set_scene", { index }); }

    // Dirac
    getDiracState() { return this.request("get_dirac_state"); }
    setDiracState(opts) { return this.request("set_dirac_state", opts); }
    getDiracMeasuringMode() { return this.request("get_dirac_measuring_mode"); }

    // Metering
    getRmsBlock() { return this.request("get_rms_block"); }
    getRmsBlockDb() { return this.request("get_rms_block_db"); }

    // Speaker config
    getOutputSpeakers() { return this.request("get_output_speakers"); }
    getSpeakerConfigNumber() { return this.request("get_speaker_config_number"); }
    getCustomOutPortNames() { return this.request("get_custom_out_port_names"); }

    // Stream
    getStreamProperties() { return this.request("get_stream_properties"); }

    // System
    poll() { return this.request("poll"); }
    getCoordinatorStatus() { return this.request("get_coordinator_status"); }
    getIp() { return this.request("get_ip"); }
    getBluetoothStatus() { return this.request("get_bluetooth_status"); }
    setBtPairingMode() { return this.request("set_bt_pairing_mode"); }
    reboot(reason) { return this.request("reboot", reason ? { reason } : {}); }
    shutdown() { return this.request("shutdown"); }
  }

  global.Tide16Client = Tide16Client;
  global.tide16GetStoredHost = getStoredHost;

  /* ---------- shared host-drawer wiring (runs on both pages) ---------- */
  function wireHostDrawer(client) {
    document.addEventListener("DOMContentLoaded", () => {
      const gearBtn = document.getElementById("gearBtn");
      const drawer = document.getElementById("hostDrawer");
      const input = document.getElementById("hostInput");
      const saveBtn = document.getElementById("hostSave");
      if (!gearBtn || !drawer || !input || !saveBtn) return;

      input.value = client.host;

      gearBtn.addEventListener("click", () => {
        drawer.classList.toggle("open");
      });
      saveBtn.addEventListener("click", () => {
        const val = input.value.trim();
        if (!val) return;
        client.setHost(val);
        drawer.classList.remove("open");
      });
      input.addEventListener("keydown", (e) => {
        if (e.key === "Enter") saveBtn.click();
      });
    });
  }
  global.tide16WireHostDrawer = wireHostDrawer;

  /* ---------- theme toggle (shared, persisted) ---------- */
  function applyStoredTheme() {
    const saved = localStorage.getItem("tide16_theme");
    if (saved === "light") document.documentElement.setAttribute("data-theme", "light");
  }
  function wireThemeToggle() {
    document.addEventListener("DOMContentLoaded", () => {
      applyStoredTheme();
      const btn = document.getElementById("themeBtn");
      if (!btn) return;
      btn.addEventListener("click", () => {
        const isLight = document.documentElement.getAttribute("data-theme") === "light";
        if (isLight) {
          document.documentElement.removeAttribute("data-theme");
          localStorage.setItem("tide16_theme", "dark");
        } else {
          document.documentElement.setAttribute("data-theme", "light");
          localStorage.setItem("tide16_theme", "light");
        }
      });
    });
  }
  global.tide16WireThemeToggle = wireThemeToggle;
})(window);
