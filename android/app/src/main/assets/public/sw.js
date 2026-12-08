/**
 * Copyright 2018 Google Inc. All Rights Reserved.
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *     http://www.apache.org/licenses/LICENSE-2.0
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

// If the loader is already loaded, just stop.
if (!self.define) {
  let registry = {};

  // Used for `eval` and `importScripts` where we can't get script URL by other means.
  // In both cases, it's safe to use a global var because those functions are synchronous.
  let nextDefineUri;

  const singleRequire = (uri, parentUri) => {
    uri = new URL(uri + ".js", parentUri).href;
    return registry[uri] || (
      
        new Promise(resolve => {
          if ("document" in self) {
            const script = document.createElement("script");
            script.src = uri;
            script.onload = resolve;
            document.head.appendChild(script);
          } else {
            nextDefineUri = uri;
            importScripts(uri);
            resolve();
          }
        })
      
      .then(() => {
        let promise = registry[uri];
        if (!promise) {
          throw new Error(`Module ${uri} didn’t register its module`);
        }
        return promise;
      })
    );
  };

  self.define = (depsNames, factory) => {
    const uri = nextDefineUri || ("document" in self ? document.currentScript.src : "") || location.href;
    if (registry[uri]) {
      // Module is already loading or loaded.
      return;
    }
    let exports = {};
    const require = depUri => singleRequire(depUri, uri);
    const specialDeps = {
      module: { uri },
      exports,
      require
    };
    registry[uri] = Promise.all(depsNames.map(
      depName => specialDeps[depName] || require(depName)
    )).then(deps => {
      factory(...deps);
      return exports;
    });
  };
}
define(['./workbox-afac4cd2'], (function (workbox) { 'use strict';

  self.skipWaiting();
  workbox.clientsClaim();
  /**
   * The precacheAndRoute() method efficiently caches and responds to
   * requests for URLs in the manifest.
   * See https://goo.gl/S9QRab
   */
  workbox.precacheAndRoute([{
    "url": "vade-icon-light.png",
    "revision": "97749f24a87fa409c8f377d994f20f70"
  }, {
    "url": "vade-icon-dark.png",
    "revision": "92112f7cf64acf8401a446ed867d8405"
  }, {
    "url": "pwa-maskable-512x512.png",
    "revision": "4dcd5cf48a39117990aa62c62c3ff6d7"
  }, {
    "url": "pwa-192x192.png",
    "revision": "7cb7b3fd4a8ded8f49622c02e3adec29"
  }, {
    "url": "pdf.worker.min.mjs",
    "revision": "8841af8d647d71fecca8f783e1e35f8b"
  }, {
    "url": "index.html",
    "revision": "0ca30ae120d3b8f8f39183a85dd0f8c3"
  }, {
    "url": "icon.svg",
    "revision": "96f47408bd0f889ff9a7180cdab2139f"
  }, {
    "url": "favicon.ico",
    "revision": "be02d06d32706c3ac5efd9e47bbf08f2"
  }, {
    "url": "apple-touch-icon.png",
    "revision": "9c795a921f4f03b90c6c2afddd1f8b36"
  }, {
    "url": "assets/vadeStorage-B_6xg5zQ.js",
    "revision": null
  }, {
    "url": "assets/ui-vendor-H2sR6GS3.js",
    "revision": null
  }, {
    "url": "assets/topicEngine-BWFJswks.js",
    "revision": null
  }, {
    "url": "assets/textTokenizer-DQeWFTh2.js",
    "revision": null
  }, {
    "url": "assets/speechPreferences-CMoC6R2S.js",
    "revision": null
  }, {
    "url": "assets/smartClozeEngine-BOUJ_2yY.js",
    "revision": null
  }, {
    "url": "assets/searchIndexEngine-D-utRm3M.js",
    "revision": null
  }, {
    "url": "assets/scrollLock-CkJ0idO2.js",
    "revision": null
  }, {
    "url": "assets/rolldown-runtime-XKyaHtl9.js",
    "revision": null
  }, {
    "url": "assets/react-vendor-CXymeO1v.js",
    "revision": null
  }, {
    "url": "assets/pdfjs-vendor-cs6ujnXA.js",
    "revision": null
  }, {
    "url": "assets/pdfReaderEngine-CpPAn-fQ.js",
    "revision": null
  }, {
    "url": "assets/pdfCoordinateTransform-BXLve01c.js",
    "revision": null
  }, {
    "url": "assets/pdfAnnotationWriter-BuMbr4j9.js",
    "revision": null
  }, {
    "url": "assets/pdf-lib-vendor-BS2ByBX8.js",
    "revision": null
  }, {
    "url": "assets/nativeSafBridge-CGKaEbH5.js",
    "revision": null
  }, {
    "url": "assets/intelligenceWorker-BfVlE0iu.js",
    "revision": null
  }, {
    "url": "assets/index-BsyBqit0.js",
    "revision": null
  }, {
    "url": "assets/index-Bgf-Sw1G.css",
    "revision": null
  }, {
    "url": "assets/hybridSpeechEngine-CcGzqi-u.js",
    "revision": null
  }, {
    "url": "assets/dist-wACaRGcQ.js",
    "revision": null
  }, {
    "url": "assets/clipboard-BQ15gG_f.js",
    "revision": null
  }, {
    "url": "assets/bionicReading-Ck4pvxg0.js",
    "revision": null
  }, {
    "url": "assets/annotationGeometry-Bb0hvoWf.js",
    "revision": null
  }, {
    "url": "assets/WorkspacePreferencesDrawer-CKvomHku.js",
    "revision": null
  }, {
    "url": "assets/SmartClozeComposerModal-BulFy5ra.js",
    "revision": null
  }, {
    "url": "assets/ReviewView-BJ6gmEzJ.js",
    "revision": null
  }, {
    "url": "assets/PdfReaderView-et2_IKcR.js",
    "revision": null
  }, {
    "url": "assets/NotebookView-CFT7oXXu.js",
    "revision": null
  }, {
    "url": "assets/LibraryView-C-rhVh8i.js",
    "revision": null
  }, {
    "url": "assets/JobAlertModal-BbPpzEgE.js",
    "revision": null
  }, {
    "url": "assets/GlobalSearchModal-CRGvr18p.js",
    "revision": null
  }, {
    "url": "assets/FirstRunSetupView-CbW6uxOn.js",
    "revision": null
  }, {
    "url": "assets/DeleteBookModal-BDUOzu9V.js",
    "revision": null
  }, {
    "url": "assets/BookMetadataModal-BjYfPwiz.js",
    "revision": null
  }, {
    "url": "assets/BackupRestoreModal-2KQsp7Z0.js",
    "revision": null
  }, {
    "url": "apple-touch-icon.png",
    "revision": "9c795a921f4f03b90c6c2afddd1f8b36"
  }, {
    "url": "favicon.ico",
    "revision": "be02d06d32706c3ac5efd9e47bbf08f2"
  }, {
    "url": "pdf.worker.min.mjs",
    "revision": "8841af8d647d71fecca8f783e1e35f8b"
  }, {
    "url": "pwa-192x192.png",
    "revision": "7cb7b3fd4a8ded8f49622c02e3adec29"
  }, {
    "url": "pwa-maskable-512x512.png",
    "revision": "4dcd5cf48a39117990aa62c62c3ff6d7"
  }, {
    "url": "vade-icon-dark.png",
    "revision": "92112f7cf64acf8401a446ed867d8405"
  }, {
    "url": "vade-icon-light.png",
    "revision": "97749f24a87fa409c8f377d994f20f70"
  }, {
    "url": "manifest.webmanifest",
    "revision": "98842b775d16e39a06c0905a04871c4f"
  }], {});
  workbox.cleanupOutdatedCaches();
  workbox.registerRoute(new workbox.NavigationRoute(workbox.createHandlerBoundToURL("index.html")));
  workbox.registerRoute(/^https:\/\/fonts\.googleapis\.com\/.*/i, new workbox.CacheFirst({
    "cacheName": "google-fonts-cache",
    plugins: [new workbox.ExpirationPlugin({
      maxEntries: 10,
      maxAgeSeconds: 31536000
    }), new workbox.CacheableResponsePlugin({
      statuses: [0, 200]
    })]
  }), 'GET');
  workbox.registerRoute(/^https:\/\/fonts\.gstatic\.com\/.*/i, new workbox.CacheFirst({
    "cacheName": "gstatic-fonts-cache",
    plugins: [new workbox.ExpirationPlugin({
      maxEntries: 15,
      maxAgeSeconds: 31536000
    }), new workbox.CacheableResponsePlugin({
      statuses: [0, 200]
    })]
  }), 'GET');

}));
