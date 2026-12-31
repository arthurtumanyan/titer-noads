/* SPDX-License-Identifier: AGPL-3.0-only
 * Copyright (c) 2026 Arthur Tumanyan
 * Stands in for Google's IMA player ads: every request ends at once with no ad, and the film starts.
 */
(() => {
  "use strict";
  if (window.google?.ima?.VERSION)
    return;
  const VERSION = "3.700.0", settings = {}, noop = () => undefined;
  const flat = text => Object.fromEntries(text.split(" ").map(name => [name, name.toLowerCase().replaceAll("_", "")]));
  class Emitter {
    constructor() { this.listeners = new Map(); }
    addEventListener(names, listener, _options, self) {
      for (const name of [names].flat())
        this.listeners.set(name, [...this.listeners.get(name) || [], self ? listener.bind(self) : listener]);
    }
    removeEventListener(names) { [names].flat().forEach(name => this.listeners.delete(name)); }
    emit(event) { (this.listeners.get(event.type) || []).forEach(listener => listener(event)); }
  }
  const adEvents = {...flat("AD_BREAK_READY AD_BUFFERING AD_CAN_PLAY AD_METADATA AD_PROGRESS ALL_ADS_COMPLETED CLICK COMPLETE CONTENT_PAUSE_REQUESTED " +
    "CONTENT_RESUME_REQUESTED DURATION_CHANGE EXPANDED_CHANGED FIRST_QUARTILE IMPRESSION INTERACTION LINEAR_CHANGED LOADED LOG MIDPOINT PAUSED RESUMED " +
    "SKIPPABLE_STATE_CHANGED SKIPPED STARTED THIRD_QUARTILE USER_CLOSE VIDEO_CLICKED VIDEO_ICON_CLICKED VOLUME_CHANGED VOLUME_MUTED")};
  class AdEvent {
    constructor(type) { this.type = type; }
    getAd() { return null; }
    getAdData() { return {}; }
  }
  AdEvent.Type = adEvents;
  class AdError {
    constructor() {
      this.errorCode = 1009;
      this.message = "The VAST response document is empty.";
    }
    getErrorCode() { return this.errorCode; }
    getVastErrorCode() { return 303; }
    getInnerError() { return null; }
    getMessage() { return this.message; }
    getType() { return "adLoadError"; }
    toString() { return `AdError ${this.errorCode}: ${this.message}`; }
  }
  AdError.ErrorCode = {VAST_EMPTY_RESPONSE: 1009};
  AdError.Type = {AD_LOAD: "adLoadError", AD_PLAY: "adPlayError"};
  class AdErrorEvent {
    constructor(context) {
      this.type = "adError";
      this.context = context;
    }
    getError() { return new AdError(); }
    getUserRequestContext() { return this.context ?? {}; }
  }
  AdErrorEvent.Type = {AD_ERROR: "adError"};
  class AdsManager extends Emitter {
    constructor() {
      super();
      this.volume = 1;
    }
    start() {
      for (const type of ["CONTENT_RESUME_REQUESTED", "ALL_ADS_COMPLETED"])
        this.emit(new AdEvent(adEvents[type]));
    }
    getVolume() { return this.volume; }
    setVolume(volume) { this.volume = volume; }
    getRemainingTime() { return -1; }
    getCuePoints() { return []; }
    getAdSkippableState() { return false; }
    isCustomPlaybackUsed() { return false; }
    isCustomClickTrackingUsed() { return false; }
  }
  for (const name of ["collapse", "configureAdsManager", "destroy", "discardAdBreak", "expand", "focus", "init", "pause", "resize", "resume", "skip", "stop", "updateAdsRenderingSettings"])
    AdsManager.prototype[name] = noop;
  class AdsManagerLoadedEvent {
    constructor(context) {
      this.type = "adsManagerLoaded";
      this.context = context;
    }
    getAdsManager() { return new AdsManager(); }
    getUserRequestContext() { return this.context ?? {}; }
  }
  AdsManagerLoadedEvent.Type = {ADS_MANAGER_LOADED: "adsManagerLoaded"};
  class AdsLoader extends Emitter {
    requestAds(_request, context) {
      requestAnimationFrame(() => {
        if (this.listeners.has("adError"))
          this.emit(new AdErrorEvent(context));
        else
          this.emit(new AdsManagerLoadedEvent(context));
      });
    }
    getSettings() { return settings; }
    getVersion() { return VERSION; }
    contentComplete() {}
    destroy() {}
  }
  class AdDisplayContainer {
    initialize() {}
    destroy() {}
  }
  class AdsRequest {
    setAdWillAutoPlay() {}
    setAdWillPlayMuted() {}
    setContinuousPlayback() {}
  }
  for (const [name, start] of Object.entries({AutoPlayAdBreaks: true, CompanionBackfill: "", DisableCustomPlaybackForIOS10Plus: false, FeatureFlags: {},
    Locale: "", NumRedirects: 5, PlayerType: "", PlayerVersion: "", Ppid: "", SessionId: "", VpaidMode: 0, DisableFlashAds: false, CookiesEnabled: true})) {
    let value = start;
    settings[`get${name}`] = () => value;
    settings[`is${name}`] = () => value;
    settings[`set${name}`] = next => { value = next; };
  }
  window.google = {...window.google, ima: {
    AdDisplayContainer, AdError, AdErrorEvent, AdEvent, AdsLoader, AdsManager, AdsManagerLoadedEvent, AdsRequest,
    AdsRenderingSettings: class {}, CompanionAdSelectionSettings: class {}, ImaSdkSettings: class { constructor() { Object.assign(this, settings); } },
    settings, VERSION, ViewMode: {FULLSCREEN: "fullscreen", NORMAL: "normal"}, UiElements: {AD_ATTRIBUTION: "adAttribution", COUNTDOWN: "countdown"},
    OmidAccessMode: {DOMAIN: "domain", FULL: "full", LIMITED: "limited"}, OmidVerificationVendor: {OTHER: 1}
  }};
  Object.assign(window.google.ima.ImaSdkSettings, {
    CompanionBackfillMode: {ALWAYS: "always", ON_MASTER_AD: "on_master_ad"}, VpaidMode: {DISABLED: 0, ENABLED: 1, INSECURE: 2}
  });
})();
