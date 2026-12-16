(() => {
  'use strict';

  // =========================================================================
  // Exact Decimal Arithmetic Engine (BigInt-scaled to eliminate float drift)
  // =========================================================================
  const TEN = 10n;

  function absBigInt(n) {
    return n < 0n ? -n : n;
  }

  function normalizeDec(coeff, scale) {
    if (coeff === 0n) {
      return { coeff: 0n, scale: 0 };
    }
    let c = coeff;
    let s = scale;
    while (s > 0 && c % TEN === 0n) {
      c /= TEN;
      s -= 1;
    }
    return { coeff: c, scale: s };
  }

  function parseDec(input) {
    const str = String(input).trim();
    if (!str || str === '-' || str === '+') {
      return { coeff: 0n, scale: 0 };
    }

    const [mantissaPart, expPart] = str.toLowerCase().split('e');
    const exp = expPart ? parseInt(expPart, 10) : 0;

    let sign = 1n;
    let mantissa = mantissaPart;
    if (mantissa.startsWith('-')) {
      sign = -1n;
      mantissa = mantissa.slice(1);
    } else if (mantissa.startsWith('+')) {
      mantissa = mantissa.slice(1);
    }

    const [intPart = '0', fracPart = ''] = mantissa.split('.');
    let digits = (intPart || '0') + fracPart;
    let scale = fracPart.length - exp;

    if (scale < 0) {
      digits += '0'.repeat(-scale);
      scale = 0;
    }

    const coeff = BigInt(digits || '0') * sign;
    return normalizeDec(coeff, scale);
  }

  function alignDec(a, b) {
    if (a.scale === b.scale) {
      return [a.coeff, b.coeff, a.scale];
    }
    if (a.scale > b.scale) {
      const diff = BigInt(a.scale - b.scale);
      return [a.coeff, b.coeff * (TEN ** diff), a.scale];
    }
    const diff = BigInt(b.scale - a.scale);
    return [a.coeff * (TEN ** diff), b.coeff, b.scale];
  }

  function addDec(a, b) {
    const [ca, cb, scale] = alignDec(a, b);
    return normalizeDec(ca + cb, scale);
  }

  function subDec(a, b) {
    const [ca, cb, scale] = alignDec(a, b);
    return normalizeDec(ca - cb, scale);
  }

  function mulDec(a, b) {
    return normalizeDec(a.coeff * b.coeff, a.scale + b.scale);
  }

  function divDec(a, b) {
    if (b.coeff === 0n) {
      throw new Error('Cannot divide by 0');
    }
    if (a.coeff === 0n) {
      return { coeff: 0n, scale: 0 };
    }

    const sign = (a.coeff < 0n) !== (b.coeff < 0n) ? -1n : 1n;
    const absA = absBigInt(a.coeff);
    const absB = absBigInt(b.coeff);

    const magA = absA.toString().length - a.scale;
    const magB = absB.toString().length - b.scale;
    const estMag = magA - magB;

    // Keep at least 12 decimal places, and more for very small quotients
    const targetScale = Math.max(12, estMag < 0 ? -estMag + 12 : 12);
    const shift = targetScale + b.scale - a.scale;

    let num;
    let den;
    if (shift >= 0) {
      num = absA * (TEN ** BigInt(shift));
      den = absB;
    } else {
      num = absA;
      den = absB * (TEN ** BigInt(-shift));
    }

    let quotient = num / den;
    const remainder = num % den;
    if (remainder * 2n >= den) {
      quotient += 1n;
    }

    return normalizeDec(sign * quotient, targetScale);
  }

  function formatDec(dec) {
    const { coeff, scale } = normalizeDec(dec.coeff, dec.scale);
    if (coeff === 0n) {
      return '0';
    }

    const isNegative = coeff < 0n;
    const digits = absBigInt(coeff).toString();
    const prefix = isNegative ? '-' : '';

    if (scale === 0) {
      if (digits.length > 15) {
        return toScientific(isNegative, digits, digits.length - 1);
      }
      return prefix + digits;
    }

    const padded = digits.padStart(scale + 1, '0');
    const splitIdx = padded.length - scale;
    const intPart = padded.slice(0, splitIdx);
    const fracPart = padded.slice(splitIdx).replace(/0+$/, '');

    if (intPart === '0' && fracPart.length > 0) {
      const leadingZeros = fracPart.match(/^0*/)[0].length;
      if (leadingZeros >= 10) {
        const sigDigits = fracPart.slice(leadingZeros);
        return toScientific(isNegative, sigDigits, -(leadingZeros + 1));
      }
    }

    if (intPart.length > 15) {
      return toScientific(isNegative, digits, intPart.length - 1);
    }

    return fracPart ? `${prefix}${intPart}.${fracPart}` : `${prefix}${intPart}`;
  }

  function toScientific(isNegative, sigDigits, exponent) {
    const trimmed = sigDigits.slice(0, 11).replace(/0+$/, '') || sigDigits[0];
    const head = trimmed[0];
    const tail = trimmed.slice(1);
    const mantissa = tail ? `${head}.${tail}` : head;
    const sign = isNegative ? '-' : '';
    const expSign = exponent >= 0 ? '+' : '';
    return `${sign}${mantissa}e${expSign}${exponent}`;
  }

  const HUNDRED = parseDec('100');

  // =========================================================================
  // Expression Evaluator (PEMDAS + Contextual Percentage)
  // =========================================================================
  function evaluateTokens(tokens) {
    if (!tokens.length) {
      return null;
    }

    // Must end with a complete number token (not a trailing operator or bare '-')
    const last = tokens[tokens.length - 1];
    if (last.type !== 'number' || last.value === '-') {
      return null;
    }

    // Build structured terms & operators
    const values = [];
    const ops = [];

    for (const token of tokens) {
      if (token.type === 'number') {
        values.push({
          val: parseDec(token.value),
          isPercent: Boolean(token.hasPercent),
        });
      } else {
        ops.push(token.value);
      }
    }

    // Single value (e.g., 50% -> 0.5)
    if (ops.length === 0) {
      const only = values[0];
      const result = only.isPercent ? divDec(only.val, HUNDRED) : only.val;
      return formatDec(result);
    }

    // Pass 1: Multiplication (×) & Division (÷)
    const addSubValues = [values[0]];
    const addSubOps = [];

    for (let i = 0; i < ops.length; i += 1) {
      const op = ops[i];
      const right = values[i + 1];

      if (op === '×' || op === '÷') {
        const left = addSubValues.pop();
        const leftNum = left.isPercent ? divDec(left.val, HUNDRED) : left.val;
        const rightNum = right.isPercent ? divDec(right.val, HUNDRED) : right.val;

        const combined = op === '×' ? mulDec(leftNum, rightNum) : divDec(leftNum, rightNum);
        addSubValues.push({ val: combined, isPercent: false });
      } else {
        addSubOps.push(op);
        addSubValues.push(right);
      }
    }

    // Pass 2: Addition (+) & Subtraction (−) with contextual %
    let acc = addSubValues[0].isPercent
      ? divDec(addSubValues[0].val, HUNDRED)
      : addSubValues[0].val;

    for (let i = 0; i < addSubOps.length; i += 1) {
      const op = addSubOps[i];
      const right = addSubValues[i + 1];

      let operand = right.val;
      if (right.isPercent) {
        // Contextual percentage: A + B% = A + (A * B / 100)
        operand = divDec(mulDec(acc, right.val), HUNDRED);
      }

      acc = op === '+' ? addDec(acc, operand) : subDec(acc, operand);
    }

    return formatDec(acc);
  }

  // =========================================================================
  // Formatting Helpers for UI Display
  // =========================================================================
  function formatNumberDisplay(rawStr) {
    if (!rawStr || rawStr === '-') {
      return rawStr;
    }
    if (rawStr.includes('e') || rawStr.includes('E')) {
      return rawStr;
    }

    const isNegative = rawStr.startsWith('-');
    const unsigned = isNegative ? rawStr.slice(1) : rawStr;
    const dotIndex = unsigned.indexOf('.');

    const intPart = dotIndex === -1 ? unsigned : unsigned.slice(0, dotIndex);
    const fracPart = dotIndex === -1 ? '' : unsigned.slice(dotIndex);
    const formattedInt = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',');

    return `${isNegative ? '-' : ''}${formattedInt}${fracPart}`;
  }

  function formatTokensDisplay(tokens) {
    if (!tokens.length) {
      return '0';
    }
    return tokens
      .map((token) => {
        if (token.type === 'operator') {
          return token.value;
        }
        const num = formatNumberDisplay(token.value);
        return token.hasPercent ? `${num}%` : num;
      })
      .join(' ');
  }

  // =========================================================================
  // State & DOM References
  // =========================================================================
  const STORAGE_THEME_KEY = 'nunu_calc_theme';
  const STORAGE_HISTORY_KEY = 'nunu_calc_history';
  const MAX_HISTORY_ITEMS = 50;
  const MAX_NUMBER_DIGITS = 16;

  const state = {
    tokens: [],
    justEvaluated: false,
    lastBinaryOp: null, // { op, rhsToken }
    errorMessage: null,
    history: [],
    historyOpenMobile: false,
    historyOpenDesktop: true,
  };

  const dom = {
    workspace: document.getElementById('workspace'),
    expressionDisplay: document.getElementById('expressionDisplay'),
    resultDisplay: document.getElementById('resultDisplay'),
    previewDisplay: document.getElementById('previewDisplay'),
    keypad: document.querySelector('.calc-keypad'),
    opButtons: Array.from(document.querySelectorAll('.btn-op')),
    allButtons: Array.from(document.querySelectorAll('.btn')),
    themeToggleBtn: document.getElementById('themeToggleBtn'),
    historyToggleBtn: document.getElementById('historyToggleBtn'),
    historyPanel: document.getElementById('historyPanel'),
    historyBackdrop: document.getElementById('historyBackdrop'),
    closeHistoryBtn: document.getElementById('closeHistoryBtn'),
    clearHistoryBtn: document.getElementById('clearHistoryBtn'),
    historyList: document.getElementById('historyList'),
    historyEmpty: document.getElementById('historyEmpty'),
    historyCount: document.getElementById('historyCount'),
    historyBadge: document.getElementById('historyBadge'),
    copyResultBtn: document.getElementById('copyResultBtn'),
    expressionWrap: document.querySelector('.display-expression-wrap'),
    mainWrap: document.querySelector('.display-main-wrap'),
  };

  // =========================================================================
  // Theme Management
  // =========================================================================
  function initTheme() {
    let savedTheme = null;
    try {
      savedTheme = localStorage.getItem(STORAGE_THEME_KEY);
    } catch {
      savedTheme = null;
    }

    const prefersDark =
      window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
    const theme = savedTheme === 'dark' || savedTheme === 'light'
      ? savedTheme
      : prefersDark
        ? 'dark'
        : 'light';

    applyTheme(theme, false);
  }

  function applyTheme(theme, persist = true) {
    document.documentElement.setAttribute('data-theme', theme);
    const nextLabel = theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode';
    dom.themeToggleBtn.setAttribute('aria-label', nextLabel);

    if (persist) {
      try {
        localStorage.setItem(STORAGE_THEME_KEY, theme);
      } catch {
        // Ignore storage errors in restricted environments
      }
    }
  }

  function toggleTheme() {
    const current = document.documentElement.getAttribute('data-theme') || 'light';
    applyTheme(current === 'dark' ? 'light' : 'dark');
  }

  // =========================================================================
  // History Management
  // =========================================================================
  function loadHistory() {
    try {
      const raw = localStorage.getItem(STORAGE_HISTORY_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          state.history = parsed.filter(
            (item) => item && typeof item.expr === 'string' && typeof item.result === 'string'
          );
        }
      }
    } catch {
      state.history = [];
    }
    renderHistory();
  }

  function saveHistory() {
    try {
      localStorage.setItem(STORAGE_HISTORY_KEY, JSON.stringify(state.history));
    } catch {
      // Ignore storage errors
    }
  }

  function addHistoryEntry(expr, result) {
    state.history.unshift({
      id: Date.now() + Math.random(),
      expr,
      result,
    });
    if (state.history.length > MAX_HISTORY_ITEMS) {
      state.history.length = MAX_HISTORY_ITEMS;
    }
    saveHistory();
    renderHistory();
  }

  function clearHistory() {
    if (!state.history.length) return;
    state.history = [];
    saveHistory();
    renderHistory();
  }

  function renderHistory() {
    const count = state.history.length;
    dom.historyCount.textContent = count === 1 ? '1 item' : `${count} items`;
    dom.clearHistoryBtn.disabled = count === 0;

    if (count > 0) {
      dom.historyBadge.hidden = false;
      dom.historyBadge.textContent = count > 99 ? '99+' : String(count);
    } else {
      dom.historyBadge.hidden = true;
    }

    // Remove existing items while preserving empty state node
    Array.from(dom.historyList.querySelectorAll('.history-item')).forEach((el) => el.remove());

    if (count === 0) {
      dom.historyEmpty.style.display = 'flex';
      return;
    }

    dom.historyEmpty.style.display = 'none';
    const fragment = document.createDocumentFragment();

    state.history.forEach((entry) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'history-item';
      btn.setAttribute('role', 'listitem');
      btn.setAttribute('aria-label', `${entry.expr} equals ${entry.result}`);

      const exprEl = document.createElement('span');
      exprEl.className = 'history-item-expr';
      exprEl.textContent = `${entry.expr} =`;

      const resEl = document.createElement('span');
      resEl.className = 'history-item-result';
      resEl.textContent = formatNumberDisplay(entry.result);

      btn.append(exprEl, resEl);
      btn.addEventListener('click', () => {
        state.errorMessage = null;
        state.tokens = [{ type: 'number', value: entry.result, hasPercent: false }];
        state.justEvaluated = true;
        state.lastBinaryOp = null;
        dom.expressionDisplay.textContent = `${entry.expr} =`;
        renderDisplay();

        if (isMobileLayout()) {
          setHistoryOpen(false);
        }
      });

      fragment.appendChild(btn);
    });

    dom.historyList.appendChild(fragment);
  }

  function isMobileLayout() {
    return window.matchMedia('(max-width: 820px)').matches;
  }

  function setHistoryOpen(open) {
    if (isMobileLayout()) {
      state.historyOpenMobile = open;
      dom.historyPanel.classList.toggle('is-open', open);
      dom.historyToggleBtn.setAttribute('aria-expanded', String(open));
    } else {
      state.historyOpenDesktop = open;
      dom.workspace.classList.toggle('history-collapsed', !open);
      dom.historyToggleBtn.setAttribute('aria-expanded', String(open));
    }
  }

  function toggleHistory() {
    if (isMobileLayout()) {
      setHistoryOpen(!state.historyOpenMobile);
    } else {
      setHistoryOpen(!state.historyOpenDesktop);
    }
  }

  // =========================================================================
  // Calculator Actions
  // =========================================================================
  function countDigits(val) {
    return val.replace(/[^0-9]/g, '').length;
  }

  function handleDigit(digit) {
    if (state.errorMessage) {
      resetState();
    }

    if (state.justEvaluated) {
      state.tokens = [{ type: 'number', value: digit, hasPercent: false }];
      state.justEvaluated = false;
      state.lastBinaryOp = null;
      dom.expressionDisplay.textContent = '';
      renderDisplay();
      return;
    }

    const last = state.tokens[state.tokens.length - 1];
    if (!last || last.type === 'operator') {
      state.tokens.push({ type: 'number', value: digit, hasPercent: false });
    } else if (last.hasPercent) {
      state.tokens.push({ type: 'operator', value: '×' });
      state.tokens.push({ type: 'number', value: digit, hasPercent: false });
    } else {
      if (countDigits(last.value) >= MAX_NUMBER_DIGITS) {
        return;
      }
      if (last.value === '0') {
        last.value = digit;
      } else if (last.value === '-0') {
        last.value = `-${digit}`;
      } else {
        last.value += digit;
      }
    }

    renderDisplay();
  }

  function handleDecimal() {
    if (state.errorMessage) {
      resetState();
    }

    if (state.justEvaluated) {
      state.tokens = [{ type: 'number', value: '0.', hasPercent: false }];
      state.justEvaluated = false;
      state.lastBinaryOp = null;
      dom.expressionDisplay.textContent = '';
      renderDisplay();
      return;
    }

    const last = state.tokens[state.tokens.length - 1];
    if (!last || last.type === 'operator') {
      state.tokens.push({ type: 'number', value: '0.', hasPercent: false });
    } else if (last.hasPercent) {
      state.tokens.push({ type: 'operator', value: '×' });
      state.tokens.push({ type: 'number', value: '0.', hasPercent: false });
    } else if (last.value === '-') {
      last.value = '-0.';
    } else if (!last.value.includes('.')) {
      last.value += '.';
    }

    renderDisplay();
  }

  function handleOperator(op) {
    if (state.errorMessage) {
      resetState();
    }

    if (state.justEvaluated) {
      state.justEvaluated = false;
      state.lastBinaryOp = null;
      dom.expressionDisplay.textContent = '';
    }

    if (!state.tokens.length) {
      if (op === '−') {
        state.tokens.push({ type: 'number', value: '-', hasPercent: false });
      } else {
        state.tokens.push({ type: 'number', value: '0', hasPercent: false });
        state.tokens.push({ type: 'operator', value: op });
      }
      renderDisplay();
      return;
    }

    const last = state.tokens[state.tokens.length - 1];
    if (last.type === 'operator') {
      last.value = op;
    } else if (last.value === '-') {
      if (op !== '−') {
        state.tokens = [
          { type: 'number', value: '0', hasPercent: false },
          { type: 'operator', value: op },
        ];
      }
    } else {
      if (last.value.endsWith('.')) {
        last.value = last.value.slice(0, -1);
      }
      state.tokens.push({ type: 'operator', value: op });
    }

    renderDisplay();
  }

  function handlePercent() {
    if (state.errorMessage) {
      resetState();
    }

    if (state.justEvaluated) {
      state.justEvaluated = false;
      state.lastBinaryOp = null;
      dom.expressionDisplay.textContent = '';
    }

    if (!state.tokens.length) {
      return;
    }

    const last = state.tokens[state.tokens.length - 1];
    if (last.type === 'number' && last.value !== '-') {
      if (last.value.endsWith('.')) {
        last.value = last.value.slice(0, -1);
      }
      if (!last.hasPercent) {
        last.hasPercent = true;
      }
      renderDisplay();
    }
  }

  function handleDelete() {
    if (state.errorMessage) {
      resetState();
      renderDisplay();
      return;
    }

    if (state.justEvaluated) {
      state.justEvaluated = false;
      state.lastBinaryOp = null;
      dom.expressionDisplay.textContent = '';
    }

    if (!state.tokens.length) {
      return;
    }

    const last = state.tokens[state.tokens.length - 1];
    if (last.type === 'operator') {
      state.tokens.pop();
    } else if (last.hasPercent) {
      last.hasPercent = false;
    } else if (last.value.includes('e') || last.value.includes('E')) {
      state.tokens.pop();
    } else if (last.value.length > 1) {
      last.value = last.value.slice(0, -1);
    } else {
      state.tokens.pop();
    }

    renderDisplay();
  }

  function resetState() {
    state.tokens = [];
    state.justEvaluated = false;
    state.lastBinaryOp = null;
    state.errorMessage = null;
    dom.expressionDisplay.textContent = '';
  }

  function handleClear() {
    resetState();
    renderDisplay();
  }

  function handleEquals() {
    if (state.errorMessage) {
      resetState();
      renderDisplay();
      return;
    }

    // Repeat last binary operation if user presses '=' consecutively
    if (state.justEvaluated && state.lastBinaryOp && state.tokens.length === 1) {
      const currentToken = state.tokens[0];
      const repeatTokens = [
        { ...currentToken },
        { type: 'operator', value: state.lastBinaryOp.op },
        { ...state.lastBinaryOp.rhsToken },
      ];
      executeEvaluation(repeatTokens);
      return;
    }

    if (!state.tokens.length) {
      return;
    }

    const last = state.tokens[state.tokens.length - 1];
    if (last.type !== 'number' || last.value === '-') {
      return;
    }

    // Clean trailing dot before saving/evaluating
    state.tokens.forEach((t) => {
      if (t.type === 'number' && t.value.endsWith('.')) {
        t.value = t.value.slice(0, -1);
      }
    });

    // Save last binary operation for optional repeated '='
    if (state.tokens.length >= 3) {
      const lastOp = state.tokens[state.tokens.length - 2];
      const lastNum = state.tokens[state.tokens.length - 1];
      if (lastOp.type === 'operator' && lastNum.type === 'number') {
        state.lastBinaryOp = { op: lastOp.value, rhsToken: { ...lastNum } };
      }
    } else {
      state.lastBinaryOp = null;
    }

    executeEvaluation(state.tokens);
  }

  function executeEvaluation(tokensToEval) {
    const exprText = formatTokensDisplay(tokensToEval);

    try {
      const resultStr = evaluateTokens(tokensToEval);
      if (resultStr === null) {
        return;
      }

      const hasOperation =
        tokensToEval.length > 1 || (tokensToEval.length === 1 && tokensToEval[0].hasPercent);

      dom.expressionDisplay.textContent = `${exprText} =`;
      state.tokens = [{ type: 'number', value: resultStr, hasPercent: false }];
      state.justEvaluated = true;
      state.errorMessage = null;

      if (hasOperation) {
        addHistoryEntry(exprText, resultStr);
      }
    } catch (err) {
      dom.expressionDisplay.textContent = `${exprText} =`;
      state.errorMessage = err.message || 'Error';
      state.tokens = [];
      state.justEvaluated = false;
      state.lastBinaryOp = null;
    }

    renderDisplay();
  }

  // =========================================================================
  // Display Rendering & Visual Feedback
  // =========================================================================
  function renderDisplay() {
    const resultEl = dom.resultDisplay;

    // Highlight active trailing operator button
    const lastToken = state.tokens[state.tokens.length - 1];
    const activeOp = lastToken && lastToken.type === 'operator' ? lastToken.value : null;
    dom.opButtons.forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.operator === activeOp);
    });

    if (state.errorMessage) {
      resultEl.textContent = state.errorMessage;
      resultEl.className = 'display-result is-error';
      dom.previewDisplay.textContent = '';
      dom.copyResultBtn.style.visibility = 'hidden';
      return;
    }

    dom.copyResultBtn.style.visibility = 'visible';
    const displayText = formatTokensDisplay(state.tokens);
    resultEl.textContent = displayText;

    // Auto-scale font size based on length
    resultEl.className = 'display-result';
    const len = displayText.length;
    if (len > 18) {
      resultEl.classList.add('size-xs');
    } else if (len > 13) {
      resultEl.classList.add('size-sm');
    } else if (len > 9) {
      resultEl.classList.add('size-md');
    }

    // Live calculation preview when an operation or % is in progress
    let previewText = '';
    if (!state.justEvaluated && state.tokens.length >= 1) {
      const needsPreview =
        state.tokens.length >= 3 ||
        (state.tokens.length === 1 && state.tokens[0].hasPercent);

      if (needsPreview) {
        try {
          const previewVal = evaluateTokens(state.tokens);
          if (previewVal !== null) {
            previewText = `= ${formatNumberDisplay(previewVal)}`;
          }
        } catch {
          previewText = '';
        }
      }
    }
    dom.previewDisplay.textContent = previewText;

    // Keep right edge visible for long inputs
    requestAnimationFrame(() => {
      dom.mainWrap.scrollLeft = dom.mainWrap.scrollWidth;
      dom.expressionWrap.scrollLeft = dom.expressionWrap.scrollWidth;
    });
  }

  function spawnRipple(btn, clientX, clientY) {
    const rect = btn.getBoundingClientRect();
    const size = Math.max(rect.width, rect.height);
    const ripple = document.createElement('span');
    ripple.className = 'ripple';
    ripple.style.width = `${size}px`;
    ripple.style.height = `${size}px`;

    const x = clientX ? clientX - rect.left - size / 2 : rect.width / 2 - size / 2;
    const y = clientY ? clientY - rect.top - size / 2 : rect.height / 2 - size / 2;
    ripple.style.left = `${x}px`;
    ripple.style.top = `${y}px`;

    btn.appendChild(ripple);
    ripple.addEventListener('animationend', () => ripple.remove(), { once: true });
  }

  function flashKeyPress(keyMatch) {
    const btn = dom.allButtons.find((el) => el.dataset.key === keyMatch);
    if (!btn) return;
    btn.classList.add('is-pressed');
    spawnRipple(btn);
    setTimeout(() => btn.classList.remove('is-pressed'), 140);
  }

  async function copyCurrentResult() {
    if (state.errorMessage) return;
    const rawValue = state.tokens.length
      ? state.tokens.map((t) => (t.type === 'operator' ? t.value : `${t.value}${t.hasPercent ? '%' : ''}`)).join(' ')
      : '0';

    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(rawValue);
      } else {
        const temp = document.createElement('textarea');
        temp.value = rawValue;
        temp.setAttribute('readonly', '');
        temp.style.position = 'absolute';
        temp.style.left = '-9999px';
        document.body.appendChild(temp);
        temp.select();
        document.execCommand('copy');
        temp.remove();
      }

      const labelEl = dom.copyResultBtn.querySelector('.copy-label');
      dom.copyResultBtn.classList.add('copied');
      labelEl.textContent = 'Copied';
      setTimeout(() => {
        dom.copyResultBtn.classList.remove('copied');
        labelEl.textContent = 'Copy';
      }, 1500);
    } catch {
      // Ignore clipboard permission failure
    }
  }

  // =========================================================================
  // Event Listeners
  // =========================================================================
  function bindEvents() {
    dom.keypad.addEventListener('click', (e) => {
      const btn = e.target.closest('.btn');
      if (!btn) return;

      if (e.detail > 0) {
        spawnRipple(btn, e.clientX, e.clientY);
      } else {
        spawnRipple(btn);
      }

      if (btn.dataset.digit !== undefined) {
        handleDigit(btn.dataset.digit);
      } else if (btn.dataset.operator !== undefined) {
        handleOperator(btn.dataset.operator);
      } else if (btn.dataset.action === 'decimal') {
        handleDecimal();
      } else if (btn.dataset.action === 'percent') {
        handlePercent();
      } else if (btn.dataset.action === 'delete') {
        handleDelete();
      } else if (btn.dataset.action === 'clear') {
        handleClear();
      } else if (btn.dataset.action === 'equals') {
        handleEquals();
      }
    });

    dom.themeToggleBtn.addEventListener('click', toggleTheme);
    dom.historyToggleBtn.addEventListener('click', toggleHistory);
    dom.closeHistoryBtn.addEventListener('click', () => setHistoryOpen(false));
    dom.historyBackdrop.addEventListener('click', () => setHistoryOpen(false));
    dom.clearHistoryBtn.addEventListener('click', clearHistory);
    dom.copyResultBtn.addEventListener('click', copyCurrentResult);

    // Sync aria-expanded when resizing between mobile and desktop
    window.addEventListener('resize', () => {
      if (isMobileLayout()) {
        dom.historyPanel.classList.toggle('is-open', state.historyOpenMobile);
        dom.historyToggleBtn.setAttribute('aria-expanded', String(state.historyOpenMobile));
      } else {
        dom.historyPanel.classList.remove('is-open');
        dom.workspace.classList.toggle('history-collapsed', !state.historyOpenDesktop);
        dom.historyToggleBtn.setAttribute('aria-expanded', String(state.historyOpenDesktop));
      }
    });

    // Keyboard Support
    document.addEventListener('keydown', (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey) {
        return;
      }

      const { key } = e;

      if (/^[0-9]$/.test(key)) {
        e.preventDefault();
        flashKeyPress(key);
        handleDigit(key);
      } else if (key === '.' || key === ',') {
        e.preventDefault();
        flashKeyPress('.');
        handleDecimal();
      } else if (key === '+') {
        e.preventDefault();
        flashKeyPress('+');
        handleOperator('+');
      } else if (key === '-') {
        e.preventDefault();
        flashKeyPress('-');
        handleOperator('−');
      } else if (key === '*') {
        e.preventDefault();
        flashKeyPress('*');
        handleOperator('×');
      } else if (key === '/') {
        e.preventDefault();
        flashKeyPress('/');
        handleOperator('÷');
      } else if (key === '%') {
        e.preventDefault();
        flashKeyPress('%');
        handlePercent();
      } else if (key === 'Enter' || key === '=') {
        e.preventDefault();
        flashKeyPress('Enter');
        handleEquals();
      } else if (key === 'Backspace') {
        e.preventDefault();
        flashKeyPress('Backspace');
        handleDelete();
      } else if (key === 'Escape' || key === 'Delete') {
        if (key === 'Escape' && isMobileLayout() && state.historyOpenMobile) {
          e.preventDefault();
          setHistoryOpen(false);
          return;
        }
        e.preventDefault();
        flashKeyPress('Escape');
        handleClear();
      } else if (key === 'h' || key === 'H') {
        e.preventDefault();
        toggleHistory();
      } else if (key === 't' || key === 'T') {
        e.preventDefault();
        toggleTheme();
      }
    });
  }

  // =========================================================================
  // Initialize App
  // =========================================================================
  initTheme();
  loadHistory();
  setHistoryOpen(!isMobileLayout());
  bindEvents();
  renderDisplay();
})();
