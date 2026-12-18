// Limita el año de todos los <input type="date"> a 4 dígitos (1900-2099).
// Sin min/max, Chrome/Edge dejan teclear hasta 6 dígitos en el año.
// Respeta los min/max que ya traiga cada control y cubre los creados después desde JS.
(function () {
  "use strict";
  var MIN = "1900-01-01";
  var MAX = "2099-12-31";

  function limit(input) {
    if (!input.min) input.min = MIN;
    if (!input.max) input.max = MAX;
  }

  function scan(root) {
    if (root.nodeType !== 1) return;
    if (root.matches && root.matches('input[type="date"]')) limit(root);
    var list = root.querySelectorAll ? root.querySelectorAll('input[type="date"]') : [];
    for (var i = 0; i < list.length; i++) limit(list[i]);
  }

  function start() {
    scan(document.documentElement);
    new MutationObserver(function (mutations) {
      for (var i = 0; i < mutations.length; i++) {
        var added = mutations[i].addedNodes;
        for (var j = 0; j < added.length; j++) scan(added[j]);
        var t = mutations[i].target;
        if (mutations[i].type === "attributes" && t.matches && t.matches('input[type="date"]')) limit(t);
      }
    }).observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["type"],
    });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})();
