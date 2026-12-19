// Berth pay button. Drop this file on any page, with no build step and no
// dependency:
//
//   <a data-berth-pay="W..." data-berth-page="https://pay.example/">Pay 5 XLM</a>
//   <script src="berth-button.js"></script>
//
// data-berth-pay   the deposit address of an invoice or an account
// data-berth-page  where the Berth pay page is hosted (the web app's address)
//
// Every such element becomes a styled button that opens the pay page for
// that address in a small window, or in a new tab when the browser blocks
// windows. The button only links to the pay page: it moves no money and
// tells your server nothing. Confirm orders from the signed webhook.
//
// Elements added later are picked up with `BerthButton.scan()`.
(function () {
  'use strict';
  var STYLE_ID = 'berth-button-style';
  var CSS =
    '.berth-pay-button{display:inline-flex;align-items:center;gap:.55em;padding:.7em 1.25em;' +
    'border-radius:999px;border:1px solid #22e6ff;background:#07080d;color:#e9fbff;' +
    'font:600 15px/1.2 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;text-decoration:none;' +
    'cursor:pointer;box-shadow:0 0 14px rgba(34,230,255,.35),inset 0 0 10px rgba(34,230,255,.12);' +
    'transition:box-shadow .15s,transform .15s}' +
    '.berth-pay-button:hover,.berth-pay-button:focus-visible{outline:none;transform:translateY(-1px);' +
    'box-shadow:0 0 22px rgba(34,230,255,.6),0 0 40px rgba(255,61,240,.25),inset 0 0 10px rgba(34,230,255,.2)}' +
    '.berth-pay-button::before{content:"";width:.6em;height:.6em;border-radius:50%;background:#ff3df0;' +
    'box-shadow:0 0 8px #ff3df0}';

  /** A muxed contract address: W followed by 68 base32 characters. */
  function isAddress(text) {
    return /^W[A-Z2-7]{68}$/.test(text);
  }

  function payUrl(page, address) {
    return page.split('#')[0] + '#/pay/' + address;
  }

  function addStyle() {
    if (document.getElementById(STYLE_ID)) return;
    var style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = CSS;
    document.head.appendChild(style);
  }

  function upgrade(element) {
    var address = (element.getAttribute('data-berth-pay') || '').trim();
    var page = (element.getAttribute('data-berth-page') || '').trim();
    if (!isAddress(address) || !/^https?:\/\//.test(page)) {
      console.warn('berth-button: needs data-berth-pay="W..." and data-berth-page="https://..."', element);
      return;
    }
    var url = payUrl(page, address);
    element.classList.add('berth-pay-button');
    if (element.tagName === 'A') {
      // Without scripts, or with windows blocked, it is still a plain link.
      element.href = url;
      element.target = '_blank';
      element.rel = 'noopener';
    } else {
      element.setAttribute('role', 'link');
      element.tabIndex = 0;
    }
    if (element.berthUrl) {
      element.berthUrl = url;
      return;
    }
    element.berthUrl = url;
    element.addEventListener('click', function (event) {
      var opened = window.open(element.berthUrl, 'berth-pay', 'popup,width=480,height=780');
      if (opened) {
        // The pay page gets no handle on the page that opened it.
        try {
          opened.opener = null;
        } catch (error) {
          // Already on another origin, which cannot reach this page anyway.
        }
        event.preventDefault();
      } else if (element.tagName !== 'A') {
        window.location.href = element.berthUrl;
      }
    });
    element.addEventListener('keydown', function (event) {
      if (element.tagName !== 'A' && (event.key === 'Enter' || event.key === ' ')) element.click();
    });
  }

  function scan(root) {
    addStyle();
    var found = (root || document).querySelectorAll('[data-berth-pay]');
    for (var i = 0; i < found.length; i += 1) upgrade(found[i]);
  }

  window.BerthButton = { scan: scan, payUrl: payUrl, isAddress: isAddress };
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () {
      scan();
    });
  } else {
    scan();
  }
})();
