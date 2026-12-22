/*
 * The Berth button. One script tag on any page becomes a button that takes
 * a visitor to this site's subscribe page (or payment page) for the plan
 * the tag names:
 *
 *   <script src="https://YOUR-BERTH-SITE/button.js"
 *           data-to="W..."          the merchant's deposit address (or an invoice's, with data-kind="pay")
 *           data-price="5"          what one period costs
 *           data-every="2592000"    the period in seconds
 *           data-name="Pro plan"    optional, shown on the subscribe page
 *           data-token="C..."       optional, a token other than XLM
 *           data-label="Subscribe"  optional, the words on the button
 *   ></script>
 *
 * The button is only a link. It holds no key and sends nothing: the page it
 * opens reads the plan from the link and everything else from the ledger,
 * and the visitor's own wallet signs there. No cookies, no requests, no
 * dependencies, and nothing is read from the page it sits on.
 */
(function () {
  'use strict';
  var script = document.currentScript;
  // A tag with no src of its own (inline, or a module) has no site to link to.
  if (!script || !script.src) return;
  var data = script.dataset;
  var site = new URL('.', script.src).href;

  function periodText(seconds) {
    var units = [
      [86400, 'day'],
      [3600, 'hour'],
      [60, 'minute'],
    ];
    for (var i = 0; i < units.length; i += 1) {
      if (seconds >= units[i][0] && seconds % units[i][0] === 0) {
        var count = seconds / units[i][0];
        return count === 1 ? units[i][1] : count + ' ' + units[i][1] + 's';
      }
    }
    return seconds === 1 ? 'second' : seconds + ' seconds';
  }

  function plan() {
    var to = (data.to || '').trim();
    if (!/^W[A-Z2-7]{68}$/.test(to)) return 'data-to must be a deposit address: W and 68 more characters';
    if ((data.kind || 'subscribe') === 'pay') {
      return { href: site + '#/pay/' + to, label: data.label || 'Pay with Berth' };
    }
    if (data.kind && data.kind !== 'subscribe') return 'data-kind is "subscribe" or "pay"';
    var price = (data.price || '').trim();
    if (!/^\d{1,12}(\.\d{1,7})?$/.test(price) || Number(price) <= 0) {
      return 'data-price must be an amount above zero, like 5 or 0.5';
    }
    var every = (data.every || '').trim();
    if (!/^[1-9]\d{0,8}$/.test(every) || Number(every) > 315360000) {
      return 'data-every must be the period in seconds, like 2592000 for 30 days';
    }
    var token = (data.token || '').trim();
    if (token && !/^C[A-Z2-7]{55}$/.test(token))
      return 'data-token must be a token contract: C and 55 more characters';
    var query = new URLSearchParams({ price: price, every: every });
    if (token) query.set('token', token);
    if (data.name) query.set('name', data.name);
    return {
      href: site + '#/subscribe/' + to + '?' + query.toString(),
      label:
        data.label || 'Subscribe · ' + price + (token ? '' : ' XLM') + ' every ' + periodText(Number(every)),
    };
  }

  var made = plan();
  var element;
  if (typeof made === 'string') {
    // Said on the page, so whoever put the tag there sees what is wrong with it.
    element = document.createElement('span');
    element.textContent = 'Berth button: ' + made;
    element.setAttribute('role', 'note');
    element.style.cssText = 'font:13px/1.4 system-ui,sans-serif;color:#b00020';
  } else {
    element = document.createElement('a');
    element.href = made.href;
    element.target = '_blank';
    element.rel = 'noopener';
    element.textContent = made.label;
    element.style.cssText =
      'display:inline-flex;align-items:center;gap:.5em;padding:.7em 1.15em;border-radius:10px;' +
      'font:600 15px/1.2 system-ui,-apple-system,Segoe UI,sans-serif;text-decoration:none;color:#06121a;' +
      'background:linear-gradient(135deg,#22e6ff,#ff3ddb);box-shadow:0 2px 14px rgba(34,230,255,.35)';
  }
  element.className = 'berth-button';
  script.insertAdjacentElement('afterend', element);
})();
