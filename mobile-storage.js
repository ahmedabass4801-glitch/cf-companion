/* Codeforces Companion - the app's own store.
   The desktop page can ask for a file, because a desktop browser can open one. A phone cannot:
   the File System Access API is either missing there or present and dead, which is what made the
   "Create" and "Open" buttons do nothing. So in the app there is no file to pick at all: the data
   lives in the app's own storage, and the app opens straight into it.
   This file loads before app.js and does two things:
     1. removes the file pickers, so the page takes its own-storage path instead of asking for a file;
     2. makes that storage answer even when IndexedDB cannot be opened, by keeping the same data in
        localStorage instead. Nothing else about the page changes. */
(function () {
  'use strict';

  /* ---- 1. there is no file picker on a phone ---- */
  function drop(name) {
    try { delete window[name]; } catch (e) {}
    try { delete Window.prototype[name]; } catch (e) {}
    try { delete Document.prototype[name]; } catch (e) {}
  }
  drop('showSaveFilePicker');
  drop('showOpenFilePicker');
  drop('showDirectoryPicker');

  /* ---- 2. the store: IndexedDB, or localStorage when IndexedDB will not open ---- */
  var LS = 'cf-companion-store:';

  function lsDb() {
    return {
      createObjectStore: function () {},
      transaction: function () {
        var tx = { oncomplete: null, onerror: null, error: null };
        tx.objectStore = function () {
          return {
            get: function (k) {
              var req = { result: undefined, error: null, onsuccess: null, onerror: null };
              var done = function () {
                if (req.error) { tx.error = req.error; if (req.onerror) req.onerror({ target: req }); if (tx.onerror) tx.onerror({ target: tx }); }
                else { if (req.onsuccess) req.onsuccess({ target: req }); if (tx.oncomplete) tx.oncomplete({ target: tx }); }
              };
              try {
                var raw = localStorage.getItem(LS + k);
                req.result = raw === null ? undefined : JSON.parse(raw).v;
              } catch (e) { req.error = e; }
              setTimeout(done, 0);
              return req;
            },
            put: function (v, k) {
              var req = { result: k, error: null, onsuccess: null, onerror: null };
              var done = function () {
                if (req.error) { tx.error = req.error; if (req.onerror) req.onerror({ target: req }); if (tx.onerror) tx.onerror({ target: tx }); }
                else { if (req.onsuccess) req.onsuccess({ target: req }); if (tx.oncomplete) tx.oncomplete({ target: tx }); }
              };
              try { localStorage.setItem(LS + k, JSON.stringify({ v: v })); } catch (e) { req.error = e; }
              setTimeout(done, 0);
              return req;
            }
          };
        };
        return tx;
      }
    };
  }

  var nativeOpen = null;
  try { if (window.indexedDB && indexedDB.open) nativeOpen = indexedDB.open.bind(indexedDB); } catch (e) {}

  function ask() { return { result: null, error: null, onsuccess: null, onerror: null, onupgradeneeded: null, done: false }; }

  function fallback(req, err) {
    if (req.done) return;
    req.done = true;
    req.result = lsDb();
    req.error = null;
    try { if (req.onupgradeneeded) req.onupgradeneeded({ target: req }); } catch (e) {}
    setTimeout(function () { if (req.onsuccess) req.onsuccess({ target: req }); }, 0);
  }

  var factory = {
    open: function (name, version) {
      var req = ask();
      if (!nativeOpen) { setTimeout(function () { fallback(req); }, 0); return req; }
      var native;
      try { native = nativeOpen(name, version); } catch (e) { setTimeout(function () { fallback(req, e); }, 0); return req; }
      native.onupgradeneeded = function (e) {
        req.result = native.result;
        if (req.onupgradeneeded) req.onupgradeneeded(e);
      };
      native.onsuccess = function (e) {
        if (req.done) return;
        req.done = true;
        req.result = native.result;
        if (req.onsuccess) req.onsuccess(e);
      };
      native.onerror = function () { fallback(req, native.error); };
      /* an engine that never answers must not leave the app blank */
      setTimeout(function () { if (!req.done) fallback(req, new Error('IndexedDB did not answer')); }, 4000);
      return req;
    }
  };

  try { Object.defineProperty(window, 'indexedDB', { value: factory, configurable: true }); }
  catch (e) { try { IDBFactory.prototype.open = factory.open; } catch (e2) {} }
})();
