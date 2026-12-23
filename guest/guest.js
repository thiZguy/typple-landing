/* Web de invitados: ver y pagar tu parte desde /i/<token>, sin la app.
   Lo carga 404.html (GitHub Pages no tiene rutas dinámicas).

   Los datos vienen de la Edge Function guest-bill, que valida el token. Todo
   texto que escribió una persona entra con textContent, nunca como HTML. */
(function () {
  'use strict';

  // Local → QA. Deliberadamente no configurable por URL: un link a
  // typpleapp.com no debe poder apuntar a otro backend.
  var IS_LOCAL = /^(localhost|127\.0\.0\.1)$/.test(location.hostname);
  var API = 'https://' + (IS_LOCAL ? 'cblyvbshrhpzgnysggtp' : 'hrpktiuyrewgapdxohgw') +
    '.supabase.co/functions/v1/guest-bill';
  // /mp/guest/ lo lee al volver del checkout: el token no viaja a Mercado Pago.
  var RETURN_KEY = 'typple.guest.return';

  var POLL_MS = 3000;
  var POLL_MAX = 20; // ~1 min

  var token = (/^\/i\/([A-Za-z0-9_-]+)\/?$/.exec(location.pathname) || [])[1];
  var root = document.getElementById('guest');
  // Resultado que informó MP al volver. Solo cambia el mensaje: quien
  // confirma el pago es el webhook, y eso llega en `settled`. Si no llega a
  // tiempo, pollSettled lo pasa a 'stale'.
  var returned = (/^#pago=(approved|pending|failed)$/.exec(location.hash) || [])[1];
  if (returned) history.replaceState(null, '', location.pathname);

  // --- helpers ---------------------------------------------------------
  function el(tag, className) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    for (var i = 2; i < arguments.length; i++) {
      var child = arguments[i];
      if (child == null) continue;
      node.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
    }
    return node;
  }

  // Espejo de src/lib/money.ts: *_cents es la unidad mínima de la moneda.
  var WHOLE_UNIT = {CLP: 1, JPY: 1, KRW: 1, VND: 1, ISK: 1};
  function money(minor, currency) {
    if (WHOLE_UNIT[currency]) return '$' + String(minor).replace(/\B(?=(\d{3})+$)/g, '.');
    return new Intl.NumberFormat('en-US', {style: 'currency', currency: currency}).format(minor / 100);
  }

  // Espejo de formatRut (src/features/payments/rut.ts).
  function rut(raw) {
    var clean = String(raw).replace(/[^0-9kK]/g, '').toUpperCase();
    if (clean.length < 2) return String(raw);
    return clean.slice(0, -1).replace(/\B(?=(\d{3})+$)/g, '.') + '-' + clean.slice(-1);
  }

  // Espejo de src/features/bills/billEmoji.ts.
  var EMOJI = [
    [/taco/i, '🌮'], [/pizza/i, '🍕'], [/burger|hamburg/i, '🍔'],
    [/sushi|ramen|poke/i, '🍣'], [/caf[eé]|coffee|brew|latte|espresso/i, '☕'],
    [/bar\b|beer|cervez|pub/i, '🍺'], [/market|super|grocer/i, '🛒'],
    [/hotel|hostal|airbnb/i, '🏨'], [/taxi|uber|cabify|gas|combustible/i, '🚕'],
  ];
  function emoji(title) {
    for (var i = 0; i < EMOJI.length; i++) if (EMOJI[i][0].test(title)) return EMOJI[i][1];
    return '🧾';
  }

  function call(action) {
    var abort = new AbortController();
    var timer = setTimeout(function () { abort.abort(); }, 20000);
    return fetch(API, {
      method: 'POST',
      headers: {'content-type': 'application/json'},
      body: JSON.stringify({token: token, action: action}),
      signal: abort.signal,
    }).then(function (res) {
      return res.json().then(function (body) {
        if (!res.ok) throw new Error(body.error || 'internal');
        return body;
      });
    }).finally(function () { clearTimeout(timer); });
  }

  function remember(on) {
    // Sin storage (modo privado estricto) el retorno cae al mensaje genérico.
    try {
      if (on) localStorage.setItem(RETURN_KEY, location.pathname);
      else localStorage.removeItem(RETURN_KEY);
    } catch (e) { /* sin storage */ }
  }

  function show() {
    root.replaceChildren(brand());
    for (var i = 0; i < arguments.length; i++) if (arguments[i]) root.appendChild(arguments[i]);
  }

  function brand() {
    var a = el('a', 'brand', 'typple');
    a.href = '/';
    return a;
  }

  // --- estados sin cuenta ------------------------------------------------
  var ERRORS = {
    invalid_token: ['Este link no es válido', 'Pide uno nuevo a quien te lo envió: al generar otro, el anterior deja de funcionar.'],
    expired: ['Este link venció', 'Pide uno nuevo a quien te lo envió.'],
    claimed: ['Esta parte ya está en la app', 'Alguien ya la vinculó a su cuenta de Typple. Si eres tú, ábrela desde la app para verla y pagar.'],
    not_sent: ['La cuenta todavía no está lista', 'Vuelve a abrir este link cuando te avisen que ya la enviaron.'],
  };

  function showError(code) {
    var known = ERRORS[code];
    var state = el('div', 'state',
      el('h1', '', known ? known[0] : 'No pudimos cargar la cuenta'),
      el('p', '', known ? known[1] : 'Revisa tu conexión e inténtalo de nuevo.'));
    state.setAttribute('role', 'alert');
    if (!known || code === 'not_sent') {
      var retry = el('button', 'btn', 'Reintentar');
      retry.onclick = load;
      state.appendChild(retry);
    }
    show(state);
  }

  // --- cuenta ------------------------------------------------------------
  function notice(kind, glyph, title, body) {
    var mark = el('div', 'mark ' + kind, glyph);
    mark.setAttribute('aria-hidden', 'true');
    var node = el('div', 'card notice', mark,
      el('p', '', el('strong', '', title), el('br'), body));
    node.setAttribute('role', 'status');
    return node;
  }

  function copyRow(label, value) {
    var btn = el('button', 'copy', 'Copiar');
    btn.setAttribute('aria-label', 'Copiar ' + label);
    var text = el('div', 'numeric', value);
    btn.onclick = function () {
      Promise.resolve().then(function () {
        return navigator.clipboard.writeText(value);
      }).then(function () {
        btn.textContent = 'Copiado';
        btn.classList.add('done');
        setTimeout(function () {
          btn.textContent = 'Copiar';
          btn.classList.remove('done');
        }, 1500);
      }, function () {
        // Navegadores embebidos sin permiso: dejamos el valor seleccionado.
        getSelection().selectAllChildren(text);
      });
    };
    return el('div', 'copy-row', el('div', '', el('div', 'meta', label), text), btn);
  }

  function transferCard(t, host) {
    var card = el('section', 'card',
      el('div', 'rail-head', el('h3', '', 'Transferencia bancaria'), el('span', 'chip', 'Gratis')),
      el('hr', 'divider'),
      copyRow('Banco', t.bank),
      copyRow('Tipo de cuenta', t.account_type),
      copyRow('Nº de cuenta', t.account_number),
      copyRow('RUT', rut(t.rut)),
      t.email ? copyRow('Email', t.email) : null,
      el('p', 'caption', 'Después de transferir, avísale a ' + host + ' para que marque tu parte como pagada.'));
    return card;
  }

  var PAY_ERRORS = {
    host_mp_unlinked: 'Este cobro ya no acepta MercadoPago.',
    host_mp_invalid: 'Este cobro ya no acepta MercadoPago.',
    bill_not_payable: 'Este cobro no se puede pagar con MercadoPago.',
    too_many_attempts: 'Hiciste muchos intentos seguidos. Espera un rato y vuelve a probar.',
  };

  function payActions(data) {
    var currency = data.bill.currency;
    var fee = data.mp.gross_cents - data.share_cents;
    var label = 'Pagar con MercadoPago · ' + money(data.mp.gross_cents, currency);
    var btn = el('button', 'btn', label);
    var error = el('p', 'error');
    error.setAttribute('role', 'alert');
    btn.onclick = function () {
      btn.disabled = true;
      btn.textContent = 'Abriendo MercadoPago…';
      error.textContent = '';
      call('pay').then(function (res) {
        remember(true);
        location.href = res.init_point;
      }).catch(function (e) {
        // Cambió algo desde que se cargó la página: mostrar el estado real.
        if (e.message === 'already_settled' || ERRORS[e.message]) return load();
        btn.disabled = false;
        btn.textContent = label;
        error.textContent = PAY_ERRORS[e.message] ||
          'MercadoPago no está disponible ahora. Inténtalo de nuevo.';
      });
    };
    // "Atrás" desde el checkout restaura la página con el botón bloqueado.
    window.onpageshow = function (ev) { if (ev.persisted) load(); };
    return el('div', 'actions', btn, error,
      el('p', 'hint', 'Tu parte más ' + money(fee, currency) +
        ' de comisión de MercadoPago. Se confirma sola, no tienes que avisar.'));
  }

  function showBill(data) {
    var currency = data.bill.currency;
    var title = data.bill.title || 'Cuenta';
    var host = data.host_name || 'quien te invitó';
    var pending = !data.settled && data.share_cents > 0;
    var hasRails = data.transfer || data.mp;
    var date = new Date(data.bill.sent_at).toLocaleDateString('es-CL',
      {day: 'numeric', month: 'short', year: 'numeric'});

    var tile = el('div', 'tile', emoji(title));
    tile.setAttribute('aria-hidden', 'true');
    var hero = el('section', 'card',
      el('div', 'hero-top', tile,
        el('div', 'hero-text', el('h1', '', title), el('p', 'caption', date)),
        el('div', 'hero-total', el('div', 'meta', 'Total'),
          el('div', 'numeric', money(data.bill.total_cents, currency)))),
      el('hr', 'divider'),
      el('div', 'share', el('strong', '', 'Tu parte'),
        el('span', 'numeric', money(data.share_cents, currency))));

    var status = null;
    if (data.settled) {
      status = notice('', '✓', 'Tu parte está pagada', 'No tienes que hacer nada más.');
    } else if (!pending) {
      status = notice('', '✓', 'No tienes nada que pagar', 'Tu parte de esta cuenta es $0.');
    } else if (returned === 'approved') {
      status = notice('wait', '…', 'Confirmando tu pago', 'Tarda unos segundos. No pagues de nuevo.');
    } else if (returned === 'stale') {
      status = notice('wait', '…', 'Aún no se confirma tu pago', 'Puede tardar unos minutos. No pagues de nuevo.');
    } else if (returned === 'pending') {
      status = notice('wait', '…', 'Tu pago está en proceso', 'MercadoPago lo está revisando. No pagues de nuevo: vuelve a este link más tarde.');
    } else if (returned === 'failed') {
      status = notice('fail', '!', 'El pago no se completó', 'Puedes intentarlo de nuevo.');
    } else if (!hasRails) {
      status = notice('wait', '!', 'Aún no hay cómo pagar aquí', 'Pregúntale a ' + host + ' cómo prefiere que le pagues.');
    }
    // Con un pago en curso no ofrecemos pagar otra vez.
    var canPay = pending && (!returned || returned === 'failed');
    var retry = null;
    if (pending && (returned === 'pending' || returned === 'stale')) {
      retry = el('button', 'btn', 'Actualizar');
      retry.onclick = load;
    }

    document.title = 'Tu parte de ' + title + ' · Typple';
    show(
      el('p', 'lead', data.settled || !pending
        ? 'Hola, ' + data.member_name
        : 'Hola, ' + data.member_name + '. Le debes a ' + host + ':'),
      hero,
      status,
      retry,
      canPay && data.mp ? payActions(data) : null,
      canPay && data.transfer ? el('p', 'meta section', data.mp ? 'O transfiere' : 'Paga con') : null,
      canPay && data.transfer ? transferCard(data.transfer, host) : null,
      foot());
    if (data.settled) remember(false);
  }

  function foot() {
    var a = el('a', '', 'Conoce Typple');
    a.href = '/';
    return el('p', 'foot hint', '¿Divides cuentas seguido? ', a);
  }

  // --- arranque ------------------------------------------------------------
  function load() {
    var busy = root.querySelector('.btn');
    if (busy) busy.disabled = true;
    call('view').then(showBill, function (e) { showError(e.message); });
  }

  function pollSettled(n) {
    setTimeout(function () {
      call('view').then(function (data) {
        if (data.settled) return showBill(data);
        if (n >= POLL_MAX) {
          returned = 'stale';
          return showBill(data);
        }
        pollSettled(n + 1);
      }, function () {
        // Corte momentáneo: seguimos hasta agotar los intentos.
        if (n < POLL_MAX) pollSettled(n + 1);
        else showError('network');
      });
    }, POLL_MS);
  }

  root.hidden = false;
  load();
  if (returned === 'approved') pollSettled(1);
})();
