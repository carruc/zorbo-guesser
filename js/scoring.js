/* Where Were We? — scoring utilities.
 * Plain script: attaches window.GameScoring in the browser,
 * and module.exports when required in Node. */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.GameScoring = api;
  }
})(typeof self !== 'undefined' ? self : globalThis, function () {
  'use strict';

  var EARTH_RADIUS_KM = 6371.0088; // mean Earth radius

  function toRadians(deg) {
    return (deg * Math.PI) / 180;
  }

  /* Great-circle distance between two lat/lng points, in kilometres. */
  function haversineDistanceKm(lat1, lng1, lat2, lng2) {
    var dLat = toRadians(lat2 - lat1);
    var dLng = toRadians(lng2 - lng1);
    var a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(toRadians(lat1)) * Math.cos(toRadians(lat2)) *
      Math.sin(dLng / 2) * Math.sin(dLng / 2);
    var c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return EARTH_RADIUS_KM * c;
  }

  /* Human-friendly distance: '420 m' (<1 km), '12.4 km' (<100 km), '1,234 km' otherwise. */
  function formatDistance(km) {
    if (!isFinite(km)) return '—';
    if (km < 1) return Math.round(km * 1000) + ' m';
    if (km < 100) {
      var v = Math.round(km * 10) / 10;
      return (Number.isInteger(v) ? String(v) : v.toFixed(1)) + ' km';
    }
    return Math.round(km).toLocaleString('en-US') + ' km';
  }

  /* GeoGuessr-style exponential decay, integer 0..5000. */
  function calculateScore(distanceKm, scaleKm) {
    if (typeof scaleKm !== 'number' || !isFinite(scaleKm) || scaleKm <= 0) scaleKm = 2000;
    if (!isFinite(distanceKm)) return 0;
    if (distanceKm < 0) distanceKm = 0;
    var score = distanceKm < 0.05
      ? 5000
      : Math.round(5000 * Math.exp(-distanceKm / scaleKm));
    if (score < 0) score = 0;
    if (score > 5000) score = 5000;
    return score;
  }

  /* Default progressive mask: 0% (no mask) on first round, smooth curve up to 80% on last round. */
  function getDefaultMaskPercent(roundIndex, totalRounds) {
    var total = Math.max(1, Math.floor(totalRounds || 1));
    if (total <= 1 || roundIndex <= 0) return 0;
    var t = Math.min(1, Math.max(0, roundIndex / (total - 1)));
    var eased = t * t * (3 - 2 * t); // smoothstep
    return Math.round(80 * eased);
  }

  /* Warm, fun dad-gift tier label & message for the final score. */
  function getScoreRating(totalScore, maxScore) {
    var ratio = maxScore > 0 ? totalScore / maxScore : 0;
    if (ratio >= 0.9) {
      return {
        ratio: ratio,
        label: '🏆 Legendary Navigator',
        message: 'Dad, you found us everywhere — the masks never stood a chance. Some places you just carry in your bones. ❤️'
      };
    }
    if (ratio >= 0.75) {
      return {
        ratio: ratio,
        label: '🗺️ Master of the Map',
        message: 'An incredible sense of place! Every trip we took together was an adventure — and you remembered them all.'
      };
    }
    if (ratio >= 0.55) {
      return {
        ratio: ratio,
        label: '📸 Sharp-Eyed Explorer',
        message: 'Great guessing, Dad! You clearly remember the journeys we shared.'
      };
    }
    if (ratio >= 0.35) {
      return {
        ratio: ratio,
        label: '🧭 Trusty Wayfinder',
        message: 'Not bad at all! You know your way around our memories.'
      };
    }
    if (ratio >= 0.15) {
      return {
        ratio: ratio,
        label: '🌍 Curious Wanderer',
        message: 'Every guess was a memory revisited. Thanks for playing along, Dad!'
      };
    }
    return {
      ratio: ratio,
      label: '💛 Memory Keeper',
      message: 'The score doesn’t matter — the memories do. Love you, Dad. ❤️'
    };
  }

  return {
    haversineDistanceKm: haversineDistanceKm,
    formatDistance: formatDistance,
    calculateScore: calculateScore,
    getDefaultMaskPercent: getDefaultMaskPercent,
    getScoreRating: getScoreRating
  };
});
