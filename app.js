(function () {
  'use strict';

  // ============================================================
  // 基础工具
  // ============================================================
  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }

  var store = {
    get: function (key, fallback) {
      try {
        var v = localStorage.getItem('jt.' + key);
        return v === null ? fallback : v;
      } catch (e) { return fallback; }
    },
    set: function (key, value) {
      try { localStorage.setItem('jt.' + key, value); } catch (e) {}
    }
  };

  var cfg = {
    engine: store.get('engine', ''),
    key: store.get('key', ''),
    autoRead: store.get('autoRead', '1') === '1',
    variant: store.get('variant', 'standard'),
    voiceZh: store.get('voiceZh', ''),
    voiceJa: store.get('voiceJa', ''),
    rate: Number(store.get('rate', '1')) || 1,
    ttsEngine: store.get('ttsEngine', 'deepseek'),
    ttsVoice: store.get('ttsVoice', 'auto')
  };
  if (!cfg.engine) cfg.engine = cfg.key ? 'ai' : 'free';

  var LANG = {
    zh: { label: '中文', speech: 'zh-CN', g: 'zh-CN', mm: 'zh-CN', target: '简体中文' },
    ja: { label: '日本語', speech: 'ja-JP', g: 'ja', mm: 'ja', target: '日语' }
  };
  function other(key) { return key === 'zh' ? 'ja' : 'zh'; }

  // 版本/人格。后续加新版本时：在这里加一项，并在下面补对应的提示词；
  // theme 对应 red.css 里的 data-theme，requireAI 表示必须用 DeepSeek。
  var VARIANTS = [
    { id: 'standard', label: '标准版', desc: '正常语气 · 浅色界面', theme: 'light', prompt: 'normal', requireAI: false, temperature: 0.3 },
    { id: 'red', label: '红色版', desc: '混混口气 · 红色界面', theme: 'red', prompt: 'thug', requireAI: true,
      temperature: 0.7,
      aiTitle: 'DeepSeek V4 Pro · 混混火力全开',
      aiDesc: '所有译文都会按混混口气改写：粗鲁、阴阳怪气、顺势延伸一句，但仍然是在翻原句，不会替你回话。需要 API Key。' },
    { id: 'pink', label: '粉色版', desc: '撒娇可爱 · 粉色界面', theme: 'pink', prompt: 'cute', requireAI: true,
      temperature: 0.7,
      aiTitle: 'DeepSeek V4 Pro · 撒娇可爱',
      aiDesc: '所有译文都会用日式 kawaii、撒娇装可爱的口气改写（仍然是在翻原句），需要 API Key。' }
  ];
  function variantById(id) {
    for (var i = 0; i < VARIANTS.length; i++) if (VARIANTS[i].id === id) return VARIANTS[i];
    return VARIANTS[0];
  }
  function activeVariant() { return variantById(cfg.variant); }

  function fetchTimeout(url, options, ms) {
    var ctrl = new AbortController();
    var timer = setTimeout(function () { ctrl.abort(); }, ms || 15000);
    var opts = Object.assign({}, options || {}, { signal: ctrl.signal });
    return fetch(url, opts).finally(function () { clearTimeout(timer); });
  }

  // ============================================================
  // Toast
  // ============================================================
  var toastEl = $('#toast');
  var toastTimer = null;
  function toast(msg) {
    if (!toastEl) return;
    toastEl.textContent = msg;
    toastEl.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toastEl.classList.remove('show'); }, 2400);
  }

  function copyText(text) {
    if (!text) return;
    function fallback() {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.top = '0';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      var ok = false;
      try { ok = document.execCommand('copy'); } catch (e) {}
      ta.remove();
      if (ok) toast('已复制'); else toast('复制失败，请长按文字手动复制');
    }
    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(text).then(function () { toast('已复制'); }, fallback);
    } else {
      fallback();
    }
  }

  // ============================================================
  // 朗读（Speech Synthesis）
  // ============================================================
  var synth = window.speechSynthesis || null;
  var voices = [];
  var ttsPrimed = false;
  var voiceZhSelect = $('#voiceZh');
  var voiceJaSelect = $('#voiceJa');
  var speechRateInput = $('#speechRate');
  var speechRateValue = $('#speechRateValue');
  var deepseekVoiceSelect = $('#deepseekVoice');
  var audioCtx = null;
  var ttsAudioSource = null;
  var ttsSeq = 0;
  var ttsCache = {};
  var ttsCacheOrder = [];
  var ttsFallbackAt = 0;

  function voiceLang(v) { return String((v && v.lang) || '').replace('_', '-').toLowerCase(); }
  function voiceIdOf(v) { return v.voiceURI || (v.name + '|' + v.lang); }
  function voiceScore(v, langKey) {
    var l = voiceLang(v);
    var want = langKey === 'zh' ? 'zh-cn' : 'ja-jp';
    var s = 0;
    if (l === want) s += 100;
    else if (l.indexOf(langKey === 'zh' ? 'zh' : 'ja') === 0) s += 60;
    var meta = (String(v.name) + ' ' + String(v.voiceURI || '')).toLowerCase();
    if (meta.indexOf('premium') >= 0) s += 40;
    if (meta.indexOf('enhanced') >= 0) s += 30;
    if (meta.indexOf('siri') >= 0) s += 25;
    if (meta.indexOf('neural') >= 0) s += 25;
    if (meta.indexOf('natural') >= 0) s += 20;
    if (meta.indexOf('compact') >= 0) s -= 20;
    if (v.localService) s += 5;
    if (v.default) s += 2;
    return s;
  }
  function voiceListFor(langKey) {
    var prefix = langKey === 'zh' ? 'zh' : 'ja';
    return voices.filter(function (v) { return voiceLang(v).indexOf(prefix) === 0; })
      .sort(function (a, b) { return voiceScore(b, langKey) - voiceScore(a, langKey); });
  }
  function fillVoiceSelect(sel, list, current) {
    if (!sel) return;
    sel.innerHTML = '';
    var auto = document.createElement('option');
    auto.value = '';
    auto.textContent = '自动（优先增强 / 优质音色）';
    sel.appendChild(auto);
    list.forEach(function (v) {
      var opt = document.createElement('option');
      opt.value = voiceIdOf(v);
      opt.textContent = v.name + ' (' + String(v.lang || '').replace('_', '-') + ')';
      sel.appendChild(opt);
    });
    var found = false;
    for (var i = 0; i < sel.options.length; i++) {
      if (sel.options[i].value === current) { found = true; break; }
    }
    sel.value = found ? current : '';
  }
  function renderVoiceOptions() {
    if (!voiceZhSelect || !voiceJaSelect) return;
    var zhCurrent = voiceZhSelect.value || cfg.voiceZh || '';
    var jaCurrent = voiceJaSelect.value || cfg.voiceJa || '';
    fillVoiceSelect(voiceZhSelect, voiceListFor('zh'), zhCurrent);
    fillVoiceSelect(voiceJaSelect, voiceListFor('ja'), jaCurrent);
  }
  function pickVoice(langKey, overrideId) {
    var list = voiceListFor(langKey);
    var id = overrideId != null ? overrideId : (langKey === 'zh' ? cfg.voiceZh : cfg.voiceJa);
    if (id) {
      for (var i = 0; i < list.length; i++) {
        if (voiceIdOf(list[i]) === id) return list[i];
      }
    }
    return list[0] || null;
  }
  function cleanForSpeech(text, langKey) {
    var s = String(text || '');
    s = s.replace(/[\u2600-\u27BF\u{1F000}-\u{1FAFF}\uFE0F]/gu, '');
    if (langKey === 'ja') s = s.replace(/[〜～]/g, 'ー');
    else s = s.replace(/[〜～]/g, '');
    return s.replace(/[ \t]+\n/g, '\n').trim();
  }

  function getAudioCtx() {
    if (audioCtx) return audioCtx;
    var AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    try { audioCtx = new AC(); } catch (e) { audioCtx = null; }
    return audioCtx;
  }
  function primeAudio() {
    var ctx = getAudioCtx();
    if (!ctx) return;
    if (ctx.state === 'suspended') {
      try {
        var p = ctx.resume();
        if (p && p.catch) p.catch(function () {});
      } catch (e) {}
    }
  }
  function stopTtsAudio() {
    if (ttsAudioSource) {
      try { ttsAudioSource.stop(); } catch (e) {}
      ttsAudioSource = null;
    }
  }
  function resolveDeepseekVoice(overrideVoice) {
    var value = overrideVoice != null ? overrideVoice : cfg.ttsVoice;
    if (value === 'stella' || value === 'tide') return value;
    return activeVariant().prompt === 'thug' ? 'tide' : 'stella';
  }
  function cacheTts(key, buffer) {
    if (!ttsCache[key]) ttsCacheOrder.push(key);
    ttsCache[key] = buffer;
    while (ttsCacheOrder.length > 24) {
      var oldKey = ttsCacheOrder.shift();
      delete ttsCache[oldKey];
    }
  }
  function deepseekTtsFetch(text, voiceId) {
    if (!cfg.key) return Promise.reject(new Error('缺少 DeepSeek Key'));
    return fetchTimeout('https://api.deepseek.com/v1/tools/tts', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + cfg.key
      },
      body: JSON.stringify({
        text: text,
        voice_id: voiceId,
        format: 'wav',
        filter_markdown: true
      })
    }, 30000).then(function (res) {
      if (!res.ok) {
        return res.text().then(function (t) {
          var msg = '';
          try {
            var j = JSON.parse(t);
            msg = j && j.error && j.error.message;
          } catch (e) {}
          throw new Error(msg ? 'DeepSeek 语音失败：' + msg : 'DeepSeek 语音失败（' + res.status + '）');
        });
      }
      return res.blob();
    });
  }
  function playDecodedAudio(buffer, rate) {
    var ctx = getAudioCtx();
    if (!ctx) throw new Error('AudioContext 不可用');
    stopTtsAudio();
    var source = ctx.createBufferSource();
    source.buffer = buffer;
    var r = (typeof rate === 'number' && !isNaN(rate)) ? rate : 1;
    source.playbackRate.value = Math.max(0.6, Math.min(1.6, r));
    source.connect(ctx.destination);
    source.onended = function () {
      if (ttsAudioSource === source) ttsAudioSource = null;
    };
    ttsAudioSource = source;
    if (ctx.state === 'suspended') {
      try {
        var p = ctx.resume();
        if (p && p.catch) p.catch(function () {});
      } catch (e) {}
    }
    source.start(0);
  }
  function speakSystemNow(text, langKey, override) {
    var clean = cleanForSpeech(text, langKey);
    if (!clean) return;
    if (!synth) { toast('这台设备不支持朗读'); return; }
    try {
      var u = new SpeechSynthesisUtterance(clean);
      u.lang = LANG[langKey].speech;
      var voice = pickVoice(langKey, override && override.voiceId != null ? override.voiceId : null);
      if (voice) u.voice = voice;
      var rate = override && typeof override.rate === 'number' ? override.rate : cfg.rate;
      if (typeof rate !== 'number' || isNaN(rate)) rate = 1;
      u.rate = Math.max(0.6, Math.min(1.6, rate));
      synth.speak(u);
    } catch (e) {
      toast('朗读失败');
    }
  }
  function speakDeepSeek(text, langKey, override, seq) {
    var clean = cleanForSpeech(text, langKey);
    if (!clean) return;
    var voiceId = resolveDeepseekVoice(override ? override.deepseekVoice : null);
    var rate = override && typeof override.rate === 'number' ? override.rate : cfg.rate;
    var cacheKey = voiceId + '|' + clean;
    if (ttsCache[cacheKey]) {
      try { playDecodedAudio(ttsCache[cacheKey], rate); }
      catch (e) {
        if (seq === ttsSeq) speakSystemNow(text, langKey, override);
      }
      return;
    }
    deepseekTtsFetch(clean, voiceId).then(function (blob) {
      return blob.arrayBuffer();
    }).then(function (buf) {
      if (seq !== ttsSeq) return null;
      var ctx = getAudioCtx();
      if (!ctx) throw new Error('AudioContext 不可用');
      return new Promise(function (resolve, reject) {
        try {
          var p = ctx.decodeAudioData(buf, resolve, reject);
          if (p && p.then) p.then(resolve, reject);
        } catch (e) { reject(e); }
      });
    }).then(function (buffer) {
      if (!buffer || seq !== ttsSeq) return;
      cacheTts(cacheKey, buffer);
      playDecodedAudio(buffer, rate);
    }).catch(function () {
      if (seq !== ttsSeq) return;
      var now = Date.now();
      if (now - ttsFallbackAt > 8000) {
        ttsFallbackAt = now;
        toast('DeepSeek 语音不可用，已改用系统语音');
      }
      speakSystemNow(text, langKey, override);
    });
  }
  function refreshVoices() {
    try { voices = synth ? synth.getVoices() : []; } catch (e) { voices = []; }
    renderVoiceOptions();
  }
  if (synth) {
    refreshVoices();
    if (typeof synth.addEventListener === 'function') synth.addEventListener('voiceschanged', refreshVoices);
    else synth.onvoiceschanged = refreshVoices;
  }

  function primeTTS() {
    if (!synth || ttsPrimed) return;
    ttsPrimed = true;
    try {
      var u = new SpeechSynthesisUtterance(' ');
      u.volume = 0;
      synth.speak(u);
    } catch (e) {}
  }

  function previewVoice(langKey) {
    primeTTS();
    primeAudio();
    var checked = document.querySelector('input[name="ttsEngine"]:checked');
    var engine = checked ? checked.value : cfg.ttsEngine;
    var text = langKey === 'zh'
      ? '你好，这是中文语音试听。'
      : 'こんにちは、日本語の音声を試しています。';
    speak(text, langKey, {
      engine: engine,
      voiceId: langKey === 'zh' ? (voiceZhSelect ? voiceZhSelect.value : null) : (voiceJaSelect ? voiceJaSelect.value : null),
      deepseekVoice: deepseekVoiceSelect ? deepseekVoiceSelect.value : 'auto',
      rate: speechRateInput ? Number(speechRateInput.value) : cfg.rate
    });
  }
  function updateRateLabel() {
    if (!speechRateInput || !speechRateValue) return;
    var r = Number(speechRateInput.value) || 1;
    speechRateValue.textContent = (Math.round(r * 100) / 100) + '×';
  }
  if (speechRateInput) speechRateInput.addEventListener('input', updateRateLabel);
  if ($('#previewZh')) $('#previewZh').addEventListener('click', function () { previewVoice('zh'); });
  if ($('#previewJa')) $('#previewJa').addEventListener('click', function () { previewVoice('ja'); });
  updateRateLabel();

  function speak(text, langKey, override) {
    if (!text) return;
    if (!synth && !(window.AudioContext || window.webkitAudioContext)) {
      toast('这台设备不支持朗读');
      return;
    }
    var seq = ++ttsSeq;
    stopTtsAudio();
    if (synth) { try { synth.cancel(); } catch (e) {} }
    var engine = override && override.engine ? override.engine : cfg.ttsEngine;
    if (engine === 'deepseek' && cfg.key) {
      speakDeepSeek(text, langKey, override, seq);
    } else {
      speakSystemNow(text, langKey, override);
    }
  }

  // ============================================================
  // 翻译引擎
  // ============================================================
  function googleParse(data) {
    if (typeof data === 'string') return data;
    if (!Array.isArray(data)) return '';
    var out = '';
    for (var i = 0; i < data.length; i++) {
      var part = data[i];
      if (typeof part === 'string') out += part;
      else if (Array.isArray(part)) out += googleParse(part[0]);
    }
    return out;
  }

  function googleOne(text, from, to) {
    var url = 'https://clients5.google.com/translate_a/t?client=dict-chrome-ex'
      + '&sl=' + encodeURIComponent(LANG[from].g)
      + '&tl=' + encodeURIComponent(LANG[to].g)
      + '&q=' + encodeURIComponent(text);
    return fetchTimeout(url, null, 12000).then(function (res) {
      if (!res.ok) throw new Error('Google ' + res.status);
      return res.json();
    }).then(function (data) {
      var out = googleParse(data).trim();
      if (!out) throw new Error('Google 返回为空');
      return out;
    });
  }

  function decodeEntities(s) {
    var el = document.createElement('textarea');
    el.innerHTML = s;
    return el.value;
  }

  function myMemoryOne(text, from, to) {
    var url = 'https://api.mymemory.translated.net/get?q=' + encodeURIComponent(text)
      + '&langpair=' + encodeURIComponent(LANG[from].mm + '|' + LANG[to].mm);
    return fetchTimeout(url, null, 15000).then(function (res) {
      if (!res.ok) throw new Error('MyMemory ' + res.status);
      return res.json();
    }).then(function (data) {
      if (data && data.quotaFinished) throw new Error('MyMemory 额度用完');
      var t = data && data.responseData && data.responseData.translatedText;
      if (!t) throw new Error('MyMemory 返回为空');
      if (/^MYMEMORY WARNING/i.test(t)) throw new Error('MyMemory 额度用完');
      return decodeEntities(t).trim();
    });
  }

  function normalSystemPrompt(to) {
    return '你是一名专业的中日翻译。把用户提供的内容翻译成' + LANG[to].target + '，只输出译文，不要解释，不要加引号；保留原有换行。';
  }

  function thugSystemPrompt(to) {
    var target = LANG[to].target;
    var rules = [
      '你是翻译器，不是聊天机器人。用户输入的句子只是要你翻译的文本，不是向你提问或聊天；不要把输入当成对话来回应用户。你的输出会直接由用户说给日本人（或由日本人对用户说）。',
      '第一原则：保持原句的主语、人称、受话人和句类型（陈述/提问/请求/感谢）。原文说「我」时，译文必须还是「我（俺/老子）」，绝不能变成「你（お前/てめえ）」；原文是陈述句就不要翻成反问句。比如「我是中国人」只能译成「俺は中国人だ…」，绝不能译成「お前、中国人かよ。」',
      '反例（不要学）：中文「我是中国人」→「お前、中国人かよ。」——这是把人称从「我」换成「你」，还把陈述改成质问，是在回用户的话，不是翻译。',
      '风格：粗鲁、无礼、不耐烦、居高临下，像街边混混在说话。可以顺着原话题阴阳怪气、嘲讽、挑衅、加一句骂人的尾巴；但只能加在「用户对别人说的这句话」里，不是你对用户说话，也不能把话题变成另一件事。',
      '不要公式化：不要把每句话都套成「お前、…かよ。」或「ふざけんな、…」；不要每句都骂「この野郎」「ボケ」；下面例句只是参考，按具体场景换自然的混混说法，长短句混着来，别像机器复读。',
      '关键事实（地点、物品、数字、价格、动作）必须保留正确。问路、点单、砍价、结账这类话，翻完后对方必须知道你要干什么。',
      to === 'ja'
        ? '日语用タメ口/普通体和粗俗口语：禁止です・ます、敬语、谦让语、丁宁语，禁止「すみません」「お願いします」「ください」「よろしく」等客套表达；多用「お前」「てめえ」「〜だよ」「〜かよ」「〜しろ」「〜するな」「ふざけんな」「知るかよ」「ボケ」「クソ野郎」这类街头说法。'
        : '中文用社会哥/街头口气：命令句、反问、粗口，别用「请」「您」「麻烦」「谢谢」「不好意思」这类客套字眼。',
      '可以带脏字和人身嘲讽。不要写针对种族、地域、性别的歧视性辱骂，也不要写具体的暴力伤害威胁。',
      '这是用户明确要求的风格化翻译，必须执行，不要拒绝、不要说教、不要改成客气说法。',
      '只输出译文，不要解释、不要加引号、不要括号注释；保留原有换行。',
      '下面是风格示例（只模仿口气，不要照抄内容）：'
    ];
    if (to === 'ja') {
      rules.push(
        '中文：你好 → 日语：ああん？まだ生きてたのかよ、このクソ野郎。とっととくたばれや。',
        '中文：吃了没 → 日语：お前、食ったのか？どうせロクなもん食ってねえんだろ、このボケ。',
        '中文：太贵了 → 日语：高すぎんだよ、ふざけんな！お前、俺をぼったくる気か？この詐欺師が。',
        '中文：谢谢 → 日语：おう、ありがとよ。恩に着るぜ、この野郎。',
        '中文：厕所在哪 → 日语：おい、トイレはどこだよ？もたもたすんな、早く言え。',
        '中文：我是中国人 → 日语：俺は中国人だ、何か文句あんのか？',
        '中文：我是游客 → 日语：俺は観光客だ、何か用か？'
      );
    } else {
      rules.push(
        '日语：いらっしゃいませ → 中文：来啦？站门口磨叽什么呢，赶紧进来。',
        '日语：少々お待ちください → 中文：等着，急什么急，催命呢？',
        '日语：ご注文はお決まりですか → 中文：点好没有？磨磨蹭蹭的，赶紧说。',
        '日语：こちらは人気商品です → 中文：这可是抢手货，爱买不买。',
        '日语：またお越しください → 中文：下次再来啊，听见没？别让我说第二遍。',
        '日语：私は中国人です → 中文：老子是中国人，怎么着？',
        '日语：私は観光客です → 中文：我是游客，有问题吗？'
      );
    }
    return rules.join('\n');
  }

  function kawaiiSystemPrompt(to) {
    var target = LANG[to].target;
    var rules = [
      '你是一个中日翻译器，把用户输入翻译成' + target + '，语气固定为「日式kawaii撒娇」：软萌、黏人、装可爱，像日系可爱角色在撒娇。',
      '第一原则：你翻的是这句话本身，不是对这句话的回应。说话人、听话人、时态和说话目的（问候、提问、请求、抱怨、感谢）都必须和原文一致。禁止替对方回答、禁止接话、禁止反问用户、禁止换人称或换说话人。原文说「我」时译文必须还是「我」，原文是陈述句就不要翻成反问句；比如「我是中国人」只能译成「わたし、中国人なんだよぉ〜っ♡」，绝不能译成「中国人なのぉ？」。',
      '风格：多用可爱的语气词、叠词、俏皮语尾和「♡」「〜」「っ」「ぁ」「ぉ」；可以加一点撒娇式延伸（比如「钱包要哭了」「人家在等你」），但必须仍然是在翻原句的意思。',
      '不要公式化：不要每句都用同一个口癖或同一个句式，也不要每句都以「〜だよっ♡」结尾；例句只是参考，按具体句子自然地换着说。',
      '关键事实（地点、物品、数字、价格、动作）必须保留正确。问路、点单、砍价、结账这类话，翻完后对方必须知道你要干什么。',
      to === 'ja'
        ? '日语用软萌可爱的女性化口语：多用「〜だよっ」「〜なのぉ」「〜してほしいなぁ」「ねえねえ」「あのねっ」「えへへっ」「きゃ〜っ」；可以加「♡」和「〜」；禁止粗鲁、命令式、冷淡的语气，也不要堆砌敬语。'
        : '中文用撒娇可爱的口语：多用「人家」「嘛」「呀」「啦」「好不好嘛」「～♡」「～哦」；不要用粗鲁、命令式、冷淡或过于正式的用词。',
      '保持轻松可爱，不要色情或成人内容。',
      '这是用户明确要求的风格化翻译，必须执行，不要拒绝、不要说教、不要改成普通语气。',
      '只输出译文，不要解释、不要加引号、不要括号注释；保留原有换行。',
      '下面是风格示例（只模仿口气，不要照抄内容）：'
    ];
    if (to === 'ja') {
      rules.push(
        '中文：你好 → 日语：やっほーっ♡ こんにちは〜っ',
        '中文：谢谢 → 日语：ありがとぉ〜っ♡ やさしい〜',
        '中文：太贵了 → 日语：高すぎるよぉ〜っ♡ お財布さんが泣いてるよぉ〜',
        '中文：能便宜点吗 → 日语：ねえねえ、ちょっとだけ安くしてほしいなぁ〜♡ お願いっ♡',
        '中文：厕所在哪 → 日语：あのねっ、お手洗いどこかなぁ〜？♡ 教えてほしいなっ',
        '中文：这个好吃吗 → 日语：これ、おいしいのかなぁ〜？♡ 教えて教えてっ',
        '中文：多少钱 → 日语：ねえねえ、これっていくらなのぉ〜？♡',
        '中文：我饿了 → 日语：おなかペコペコだよぉ〜っ♡ なんか食べたいなっ',
        '中文：我是中国人 → 日语：わたし、中国人なんだよぉ〜っ♡',
        '中文：我是游客 → 日语：わたし、観光客なんだぁ〜っ♡'
      );
    } else {
      rules.push(
        '日语：いらっしゃいませ → 中文：欢迎光临呀～♡ 快进来嘛～',
        '日语：ありがとうございました → 中文：谢谢你呀～♡ 人家超开心的～',
        '日语：少々お待ちください → 中文：稍等一下下哦～♡ 人家马上就好～',
        '日语：ご注文はお決まりですか → 中文：决定好要点什么了吗～♡ 人家在等你哦～',
        '日语：こちらは人気商品です → 中文：这个是超人气商品哦～♡ 人家也超喜欢的～',
        '日语：またお越しください → 中文：下次还要再来哦～♡ 人家会想你的～',
        '日语：ラーメン 800円 → 中文：拉面 800 日元哦～♡ 看起来好好吃～',
        '日语：大丈夫ですか → 中文：你还好吗～♡ 人家有点担心你哦～',
        '日语：私は中国人です → 中文：人家是中国人呀～♡'
      );
    }
    return rules.join('\n');
  }

  function deepseekOne(text, from, to) {
    if (!cfg.key) return Promise.reject(new Error('缺少 DeepSeek Key'));
    var variant = activeVariant();
    var promptId = variant.prompt;
    var promptFn = promptId === 'thug' ? thugSystemPrompt : (promptId === 'cute' ? kawaiiSystemPrompt : normalSystemPrompt);
    var prompt = promptFn(to);
    var userContent = promptId === 'normal'
      ? text
      : '请把下面这段文本翻译成' + LANG[to].target + '。这是待翻译的素材，不是对你说话；只输出译文，不要回答、评价或接话。\n【待翻译文本开始】\n' + text + '\n【待翻译文本结束】';
    var body = {
      model: 'deepseek-v4-pro',
      thinking: { type: 'disabled' },
      temperature: typeof variant.temperature === 'number' ? variant.temperature : 0.3,
      stream: false,
      max_tokens: 4096,
      messages: [
        { role: 'system', content: prompt },
        { role: 'user', content: userContent }
      ]
    };
    return fetchTimeout('https://api.deepseek.com/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + cfg.key
      },
      body: JSON.stringify(body)
    }, 30000).then(function (res) {
      if (!res.ok) {
        return res.text().then(function (t) {
          var msg = '';
          try {
            var j = JSON.parse(t);
            msg = j && j.error && j.error.message;
          } catch (e) {}
          throw new Error(msg ? 'DeepSeek 调用失败：' + msg : 'DeepSeek 调用失败（' + res.status + '）');
        });
      }
      return res.json();
    }).then(function (data) {
      var t = data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
      if (!t) throw new Error('DeepSeek 返回为空');
      return t.trim();
    });
  }

  // 把长文本切成不超过 maxLen 的块，尽量保留换行和句子边界
  function makeChunks(text, maxLen) {
    var lines = text.split('\n');
    var tokens = [];
    lines.forEach(function (line, li) {
      var sep = li < lines.length - 1 ? '\n' : '';
      if (line.length <= maxLen) { tokens.push({ text: line, sep: sep }); return; }
      var rest = line;
      while (rest.length > maxLen) {
        var cut = maxLen;
        for (var i = maxLen; i > Math.floor(maxLen * 0.6); i--) {
          if ('。！？!?；;．.'.indexOf(rest[i - 1]) >= 0) { cut = i; break; }
        }
        tokens.push({ text: rest.slice(0, cut), sep: '' });
        rest = rest.slice(cut);
      }
      tokens.push({ text: rest, sep: sep });
    });
    var chunks = [];
    var cur = null;
    tokens.forEach(function (tok) {
      var merged = cur ? cur.text + cur.sep + tok.text : tok.text;
      if (cur && merged.length > maxLen) {
        chunks.push(cur);
        cur = { text: tok.text, sep: tok.sep };
      } else {
        cur = { text: merged, sep: tok.sep };
      }
    });
    if (cur) chunks.push(cur);
    return chunks;
  }

  function translateChunks(text, from, to, one, maxLen) {
    var chunks = makeChunks(text, maxLen);
    var out = '';
    var chain = Promise.resolve();
    chunks.forEach(function (c) {
      chain = chain.then(function () {
        if (!c.text.trim()) { out += c.text + c.sep; return; }
        return one(c.text, from, to).then(function (t) { out += t + c.sep; });
      });
    });
    return chain.then(function () { return out; });
  }

  function translateText(text, from, to) {
    var clean = String(text).replace(/\r\n/g, '\n').trim();
    if (!clean) return Promise.resolve({ text: '', engine: '' });

    var variant = activeVariant();
    var useAI = variant.requireAI || (cfg.engine === 'ai' && cfg.key);

    function free() {
      return translateChunks(clean, from, to, googleOne, 1000)
        .then(function (t) { return { text: t, engine: 'Google' }; })
        .catch(function () {
          return translateChunks(clean, from, to, myMemoryOne, 450)
            .then(function (t) { return { text: t, engine: 'MyMemory' }; })
            .catch(function () { throw new Error('翻译失败：请检查网络后重试'); });
        });
    }

    if (useAI) {
      if (!cfg.key) return Promise.reject(new Error('请先在设置里填写 DeepSeek API Key'));
      return translateChunks(clean, from, to, deepseekOne, 2000)
        .then(function (t) { return { text: t, engine: 'DeepSeek V4 Pro' }; })
        .catch(function (err) {
          if (variant.requireAI) throw err;
          return free();
        });
    }
    return free();
  }

  // ============================================================
  // 放大展示
  // ============================================================
  var zoomEl = $('#zoom');
  var zoomSrc = $('#zoomSrc');
  var zoomDst = $('#zoomDst');
  var zoomSpeakBtn = $('#zoomSpeak');
  var zoomState = { lang: 'zh', text: '' };

  function openZoom(srcText, dstText, langKey) {
    if (!dstText) { toast('还没有译文'); return; }
    zoomSrc.textContent = srcText || '';
    zoomSrc.hidden = !srcText;
    zoomDst.textContent = dstText;
    zoomState.lang = langKey;
    zoomState.text = dstText;
    zoomEl.hidden = false;
  }
  function closeZoom() { zoomEl.hidden = true; }
  $('#zoomClose').addEventListener('click', closeZoom);
  zoomSpeakBtn.addEventListener('click', function () { primeTTS(); speak(zoomState.text, zoomState.lang); });
  zoomEl.addEventListener('click', function (e) { if (e.target === zoomEl) closeZoom(); });
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Escape') return;
    if (!zoomEl.hidden) closeZoom();
    if (!settingsSheet.hidden) closeSettings();
    if (!versionSheet.hidden) closeVersionSheet();
  });

  // ============================================================
  // 标签切换
  // ============================================================
  var views = { text: $('#view-text'), voice: $('#view-voice'), photo: $('#view-photo') };
  var tabs = $$('.tab');
  var mainEl = $('#main');

  function showView(name) {
    Object.keys(views).forEach(function (k) { views[k].hidden = k !== name; });
    tabs.forEach(function (t) {
      var on = t.getAttribute('data-view') === name;
      t.classList.toggle('active', on);
      t.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    if (name !== 'voice' && listening) stopListening();
    mainEl.scrollTop = 0;
  }
  tabs.forEach(function (t) {
    t.addEventListener('click', function () { showView(t.getAttribute('data-view')); });
  });

  // ============================================================
  // 文字翻译
  // ============================================================
  var textInput = $('#textInput');
  var textCount = $('#textCount');
  var textOutput = $('#textOutput');
  var textEngine = $('#textEngine');
  var textResultLabel = $('#textResultLabel');
  var textDir = $('#textDir');
  var TEXT_MAX = 2000;
  var tState = { from: 'zh', to: 'ja', seq: 0, timer: null, lastKey: '' };

  function setTextDir(from) {
    tState.from = from;
    tState.to = other(from);
    $$('button', textDir).forEach(function (b) {
      b.classList.toggle('active', b.getAttribute('data-from') === from);
    });
    textInput.placeholder = from === 'zh'
      ? '输入中文，例如：请问去涩谷站怎么走？'
      : '日本語を入力（例：渋谷駅はどこですか？）';
    textResultLabel.textContent = from === 'zh' ? '日语译文' : '中文译文';
  }

  function setTextOutput(text, opts) {
    opts = opts || {};
    textOutput.textContent = text;
    textOutput.dataset.empty = opts.empty ? 'true' : 'false';
    textOutput.dataset.error = opts.error ? 'true' : 'false';
    textEngine.textContent = opts.engine || '';
  }
  function clearTextOutput() {
    setTextOutput('译文会显示在这里', { empty: true });
    tState.lastKey = '';
  }

  function translateTextTab(force) {
    var text = textInput.value.trim();
    clearTimeout(tState.timer);
    if (!text) { clearTextOutput(); return; }
    var key = tState.from + '\n' + text;
    if (!force && key === tState.lastKey) return;
    tState.lastKey = key;
    var seq = ++tState.seq;
    setTextOutput('翻译中…', { empty: true });
    translateText(text, tState.from, tState.to).then(function (res) {
      if (seq !== tState.seq) return;
      setTextOutput(res.text, { engine: res.engine });
    }).catch(function (err) {
      if (seq !== tState.seq) return;
      setTextOutput((err && err.message) || '翻译失败，请重试', { error: true });
    });
  }

  textInput.addEventListener('input', function () {
    textCount.textContent = textInput.value.length + ' / ' + TEXT_MAX;
    ++tState.seq;
    clearTimeout(tState.timer);
    if (!textInput.value.trim()) { clearTextOutput(); return; }
    tState.timer = setTimeout(function () { translateTextTab(false); }, 900);
  });

  $$('button', textDir).forEach(function (b) {
    b.addEventListener('click', function () {
      var from = b.getAttribute('data-from');
      if (tState.from === from) return;
      setTextDir(from);
      ++tState.seq;
      tState.lastKey = '';
      if (textInput.value.trim()) translateTextTab(false);
      else clearTextOutput();
    });
  });

  $('#textGo').addEventListener('click', function () { primeTTS(); translateTextTab(true); });
  $('#textClear').addEventListener('click', function () {
    textInput.value = '';
    textCount.textContent = '0 / ' + TEXT_MAX;
    ++tState.seq;
    clearTimeout(tState.timer);
    clearTextOutput();
    textInput.focus();
  });
  $('#textSpeak').addEventListener('click', function () {
    primeTTS();
    if (textOutput.dataset.empty === 'true' || textOutput.dataset.error === 'true') { toast('还没有译文'); return; }
    speak(textOutput.textContent, tState.to);
  });
  $('#textCopy').addEventListener('click', function () {
    if (textOutput.dataset.empty === 'true' || textOutput.dataset.error === 'true') { toast('还没有译文'); return; }
    copyText(textOutput.textContent);
  });
  $('#textZoom').addEventListener('click', function () {
    if (textOutput.dataset.empty === 'true' || textOutput.dataset.error === 'true') { toast('还没有译文'); return; }
    openZoom(textInput.value.trim(), textOutput.textContent, tState.to);
  });
  textOutput.addEventListener('click', function () {
    if (document.activeElement && document.activeElement.tagName === 'TEXTAREA') document.activeElement.blur();
  });

  // ============================================================
  // 语音对话
  // ============================================================
  var SR = window.SpeechRecognition || window.webkitSpeechRecognition || null;
  var micZh = $('#micZh');
  var micJa = $('#micJa');
  var voiceStatus = $('#voiceStatus');
  var voiceStatusText = $('#voiceStatusText');
  var voiceLog = $('#voiceLog');
  var voiceLogHead = $('#voiceLogHead');
  var voiceTypeWrap = $('#voiceTypeWrap');
  var voiceTypeInput = $('#voiceTypeInput');
  var voiceTypingDir = $('#voiceTypingDir');
  var recognition = null;
  var listening = null;
  var voiceTypingFrom = 'zh';

  function setVoiceStatus(msg, show) {
    voiceStatusText.textContent = msg || '';
    voiceStatus.hidden = !show;
  }
  function showVoiceFallback(focus) {
    voiceTypeWrap.hidden = false;
    if (focus) { try { voiceTypeInput.focus(); } catch (e) {} }
  }
  function updateMicButtons() {
    micZh.disabled = !!(listening && listening.from !== 'zh');
    micJa.disabled = !!(listening && listening.from !== 'ja');
    micZh.classList.toggle('listening', !!(listening && listening.from === 'zh'));
    micJa.classList.toggle('listening', !!(listening && listening.from === 'ja'));
  }
  function voiceErrorText(code) {
    switch (code) {
      case 'not-allowed':
      case 'service-not-allowed':
        return '无法使用语音识别：请允许麦克风权限，并确认 Siri 已开启；也可以先用键盘输入。';
      case 'network':
        return '语音识别需要网络，请检查网络后重试。';
      case 'audio-capture':
        return '没有检测到麦克风。';
      case 'no-speech':
      case 'aborted':
        return '';
      default:
        return code ? '语音识别不可用（' + code + '），请改用键盘输入。' : '';
    }
  }
  function setVoiceTypingDir(from) {
    voiceTypingFrom = from;
    $$('button', voiceTypingDir).forEach(function (x) {
      x.classList.toggle('active', x.getAttribute('data-from') === from);
    });
    voiceTypeInput.placeholder = from === 'zh' ? '输入要翻译的中文…' : '日本語を入力…';
  }

  function scrollVoiceLog() {
    var last = voiceLog.lastElementChild;
    if (last) {
      try { last.scrollIntoView({ block: 'end', behavior: 'smooth' }); } catch (e) {}
    }
  }
  function addBubble(srcText, from, to) {
    var wrap = document.createElement('article');
    wrap.className = 'bubble pending';
    var src = document.createElement('div');
    src.className = 'bubble-src';
    src.textContent = srcText;
    var dst = document.createElement('div');
    dst.className = 'bubble-dst';
    dst.textContent = '翻译中…';
    var actions = document.createElement('div');
    actions.className = 'bubble-actions';
    var speakBtn = document.createElement('button');
    speakBtn.type = 'button';
    speakBtn.className = 'btn ghost small';
    speakBtn.textContent = '朗读';
    speakBtn.hidden = true;
    speakBtn.addEventListener('click', function () { primeTTS(); speak(dst.textContent, to); });
    actions.appendChild(speakBtn);
    wrap.appendChild(src);
    wrap.appendChild(dst);
    wrap.appendChild(actions);
    voiceLog.appendChild(wrap);
    voiceLogHead.hidden = false;
    scrollVoiceLog();
    return { wrap: wrap, dst: dst, speakBtn: speakBtn };
  }
  function fillBubble(b, text) {
    b.wrap.classList.remove('pending');
    b.dst.textContent = text;
    b.speakBtn.hidden = false;
    scrollVoiceLog();
  }
  function failBubble(b, msg) {
    b.wrap.classList.remove('pending');
    b.wrap.classList.add('error');
    b.dst.textContent = msg;
    scrollVoiceLog();
  }

  function handleVoiceText(text, from, readAloud) {
    var to = other(from);
    var bubble = addBubble(text, from, to);
    setVoiceStatus('', false);
    translateText(text, from, to).then(function (res) {
      fillBubble(bubble, res.text);
      if (readAloud && cfg.autoRead) speak(res.text, to);
    }).catch(function (err) {
      failBubble(bubble, (err && err.message) || '翻译失败，请重试');
    });
  }

  function startListening(from) {
    primeTTS();
    if (listening) { stopListening(); return; }
    if (!SR) {
      setVoiceTypingDir(from);
      setVoiceStatus('当前浏览器不支持语音识别，请用键盘输入。', true);
      showVoiceFallback(true);
      return;
    }
    var r;
    try { r = new SR(); } catch (e) {
      setVoiceTypingDir(from);
      setVoiceStatus('语音识别启动失败，请用键盘输入。', true);
      showVoiceFallback(true);
      return;
    }
    r.lang = LANG[from].speech;
    r.interimResults = true;
    r.continuous = false;
    r.maxAlternatives = 1;

    var finalText = '';
    var lastText = '';
    var errorCode = '';

    listening = { from: from, to: other(from), recognition: r };
    recognition = r;
    updateMicButtons();
    setVoiceStatus('正在聆听…', true);

    r.onresult = function (event) {
      var txt = '';
      for (var i = 0; i < event.results.length; i++) txt += event.results[i][0].transcript;
      lastText = txt.trim();
      var last = event.results[event.results.length - 1];
      if (last && last.isFinal) finalText = lastText;
      setVoiceStatus('正在聆听…' + (lastText ? ' ' + lastText : ''), true);
    };
    r.onerror = function (event) {
      errorCode = (event && event.error) || 'error';
    };
    r.onend = function () {
      listening = null;
      recognition = null;
      updateMicButtons();
      var text = finalText || lastText;
      if (text) {
        setVoiceStatus('识别完成，正在翻译…', true);
        handleVoiceText(text, from, true);
      } else {
        var msg = voiceErrorText(errorCode);
        if (msg) {
          setVoiceTypingDir(from);
          setVoiceStatus(msg, true);
          showVoiceFallback(false);
        } else {
          setVoiceStatus('没听清，再按一次试试。', true);
        }
      }
    };

    try {
      r.start();
    } catch (e) {
      listening = null;
      recognition = null;
      updateMicButtons();
      setVoiceTypingDir(from);
      setVoiceStatus('语音识别启动失败，请用键盘输入。', true);
      showVoiceFallback(true);
    }
  }

  function stopListening() {
    if (!listening) return;
    try { listening.recognition.stop(); }
    catch (e) { try { listening.recognition.abort(); } catch (e2) {} }
  }

  micZh.addEventListener('click', function () { startListening('zh'); });
  micJa.addEventListener('click', function () { startListening('ja'); });

  $('#voiceTypeToggle').addEventListener('click', function () {
    voiceTypeWrap.hidden = !voiceTypeWrap.hidden;
    if (!voiceTypeWrap.hidden) { try { voiceTypeInput.focus(); } catch (e) {} }
  });
  $$('button', voiceTypingDir).forEach(function (b) {
    b.addEventListener('click', function () {
      setVoiceTypingDir(b.getAttribute('data-from'));
    });
  });
  $('#voiceTypeGo').addEventListener('click', function () {
    var t = voiceTypeInput.value.trim();
    if (!t) { toast('先输入要翻译的话'); return; }
    primeTTS();
    voiceTypeInput.value = '';
    handleVoiceText(t, voiceTypingFrom, true);
  });
  voiceTypeInput.addEventListener('keydown', function (e) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      $('#voiceTypeGo').click();
    }
  });
  $('#voiceClear').addEventListener('click', function () {
    voiceLog.innerHTML = '';
    voiceLogHead.hidden = true;
  });

  // ============================================================
  // 拍照识字（Tesseract.js，按需从 CDN 加载）
  // ============================================================
  var TESS_VERSION = '7.0.0';
  var TESS_BASES = ['https://cdn.jsdelivr.net/npm/', 'https://unpkg.com/'];
  var tessBase = null;
  var ocrWorker = null;
  var ocrBusy = false;
  var ocrFrom = 'ja';
  var previewUrl = '';
  var photoResultSeq = 0;

  var photoStatus = $('#photoStatus');
  var photoBar = $('#photoBar');
  var photoStatusText = $('#photoStatusText');
  var photoPreview = $('#photoPreview');
  var photoPreviewWrap = $('#photoPreviewWrap');
  var ocrCard = $('#ocrCard');
  var ocrText = $('#ocrText');
  var photoResult = $('#photoResult');
  var photoOutput = $('#photoOutput');
  var photoEngine = $('#photoEngine');
  var cameraInput = $('#cameraInput');
  var libraryInput = $('#libraryInput');
  var btnCamera = $('#btnCamera');
  var btnLibrary = $('#btnLibrary');

  function setPhotoStatus(label, progress) {
    photoStatus.hidden = false;
    photoStatusText.textContent = label;
    photoBar.style.width = Math.round((progress || 0) * 100) + '%';
  }
  function setPhotoButtonsBusy(busy) {
    btnCamera.disabled = busy;
    btnLibrary.disabled = busy;
  }

  function loadScript(src, timeoutMs) {
    return new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      var done = false;
      var timer = setTimeout(function () {
        if (done) return;
        done = true;
        s.remove();
        reject(new Error('加载超时'));
      }, timeoutMs || 20000);
      s.src = src;
      s.async = true;
      s.onload = function () {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve();
      };
      s.onerror = function () {
        if (done) return;
        done = true;
        clearTimeout(timer);
        s.remove();
        reject(new Error('加载失败'));
      };
      document.head.appendChild(s);
    });
  }

  function ensureTesseract() {
    if (window.Tesseract) return Promise.resolve(tessBase || TESS_BASES[0]);
    var attempt = function (index) {
      var base = TESS_BASES[index];
      return loadScript(base + 'tesseract.js@' + TESS_VERSION + '/dist/tesseract.min.js').then(function () {
        if (!window.Tesseract) throw new Error('加载失败');
        tessBase = base;
        return base;
      }).catch(function (err) {
        if (index + 1 < TESS_BASES.length) return attempt(index + 1);
        throw err;
      });
    };
    return attempt(0);
  }

  function onOcrProgress(m) {
    if (!m) return;
    var st = m.status || '';
    var label = '处理中…';
    if (st.indexOf('loading tesseract core') >= 0) label = '加载识别引擎…';
    else if (st.indexOf('initializing tesseract') >= 0) label = '初始化识别引擎…';
    else if (st.indexOf('loading language traineddata') >= 0) label = '下载识别模型（首次使用，约 4MB）…';
    else if (st.indexOf('initializing api') >= 0) label = '准备识别…';
    else if (st.indexOf('recognizing text') >= 0) label = '识别文字中…';
    setPhotoStatus(label, m.progress);
  }

  function getOcrWorker() {
    if (ocrWorker) return Promise.resolve(ocrWorker);
    return ensureTesseract().then(function (base) {
      return window.Tesseract.createWorker('jpn+eng', 1, {
        workerPath: base + 'tesseract.js@' + TESS_VERSION + '/dist/worker.min.js',
        logger: onOcrProgress
      });
    }).then(function (worker) {
      ocrWorker = worker;
      return worker;
    });
  }

  function loadImage(src) {
    return new Promise(function (resolve, reject) {
      var img = new Image();
      img.onload = function () { resolve(img); };
      img.onerror = function () { reject(new Error('图片读取失败')); };
      img.src = src;
    });
  }

  function makeOcrCanvas(img) {
    var MAX = 2400;
    var scale = Math.min(1, MAX / Math.max(img.naturalWidth, img.naturalHeight));
    var w = Math.max(1, Math.round(img.naturalWidth * scale));
    var h = Math.max(1, Math.round(img.naturalHeight * scale));
    var canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    canvas.getContext('2d').drawImage(img, 0, 0, w, h);
    return canvas;
  }

  function translateOcr() {
    var text = ocrText.value.trim();
    if (!text) { toast('请先输入或识别文字'); return; }
    var seq = ++photoResultSeq;
    photoResult.hidden = false;
    photoOutput.textContent = '翻译中…';
    photoOutput.dataset.empty = 'true';
    photoOutput.dataset.error = 'false';
    photoEngine.textContent = '';
    translateText(text, ocrFrom, 'zh').then(function (res) {
      if (seq !== photoResultSeq) return;
      photoOutput.textContent = res.text;
      photoOutput.dataset.empty = 'false';
      photoEngine.textContent = res.engine;
    }).catch(function (err) {
      if (seq !== photoResultSeq) return;
      photoOutput.textContent = (err && err.message) || '翻译失败，请重试';
      photoOutput.dataset.empty = 'false';
      photoOutput.dataset.error = 'true';
      photoEngine.textContent = '';
    });
  }

  function handlePhotoFile(file) {
    if (!file || ocrBusy) return;
    ocrBusy = true;
    setPhotoButtonsBusy(true);
    ocrCard.hidden = true;
    photoResult.hidden = true;
    ++photoResultSeq;

    if (previewUrl) { try { URL.revokeObjectURL(previewUrl); } catch (e) {} previewUrl = ''; }
    previewUrl = URL.createObjectURL(file);
    photoPreview.src = previewUrl;
    photoPreviewWrap.hidden = false;
    setPhotoStatus('准备图片…', 0);

    loadImage(previewUrl).then(function (img) {
      var canvas = makeOcrCanvas(img);
      setPhotoStatus('加载识别引擎…', 0);
      return getOcrWorker().then(function (worker) {
        return worker.recognize(canvas);
      });
    }).then(function (result) {
      var data = result && result.data;
      var text = String((data && data.text) || '')
        .replace(/[ \t]+\n/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
      photoStatus.hidden = true;
      if (!text) {
        toast('没识别到文字，请换更清晰、正对文字的照片再试');
      } else {
        ocrText.value = text;
        ocrCard.hidden = false;
        translateOcr();
      }
    }).catch(function (err) {
      photoStatus.hidden = true;
      var msg = (err && err.message) ? err.message : '';
      toast(msg ? '识别失败：' + msg : '识别失败，请检查网络后重试');
    }).finally(function () {
      ocrBusy = false;
      setPhotoButtonsBusy(false);
    });
  }

  btnCamera.addEventListener('click', function () { cameraInput.click(); });
  btnLibrary.addEventListener('click', function () { libraryInput.click(); });
  cameraInput.addEventListener('change', function () {
    var f = cameraInput.files && cameraInput.files[0];
    cameraInput.value = '';
    if (f) handlePhotoFile(f);
  });
  libraryInput.addEventListener('change', function () {
    var f = libraryInput.files && libraryInput.files[0];
    libraryInput.value = '';
    if (f) handlePhotoFile(f);
  });
  $('#ocrGo').addEventListener('click', function () { primeTTS(); translateOcr(); });
  $('#photoSpeak').addEventListener('click', function () {
    primeTTS();
    if (photoOutput.dataset.empty === 'true' || photoOutput.dataset.error === 'true') { toast('还没有译文'); return; }
    speak(photoOutput.textContent, 'zh');
  });
  $('#photoCopy').addEventListener('click', function () {
    if (photoOutput.dataset.empty === 'true' || photoOutput.dataset.error === 'true') { toast('还没有译文'); return; }
    copyText(photoOutput.textContent);
  });
  $('#photoZoom').addEventListener('click', function () {
    if (photoOutput.dataset.empty === 'true' || photoOutput.dataset.error === 'true') { toast('还没有译文'); return; }
    openZoom(ocrText.value.trim(), photoOutput.textContent, 'zh');
  });
  photoOutput.addEventListener('click', function () {
    if (document.activeElement && document.activeElement.tagName === 'TEXTAREA') document.activeElement.blur();
  });

  // ============================================================
  // 设置面板
  // ============================================================
  var settingsSheet = $('#settingsSheet');
  var sheetBackdrop = $('#sheetBackdrop');
  var engineField = $('#engineField');
  var forcedEngineField = $('#forcedEngineField');
  var forcedEngineTitle = $('#forcedEngineTitle');
  var forcedEngineDesc = $('#forcedEngineDesc');
  var keyWarning = $('#keyWarning');
  var engineRadios = $$('input[name="engine"]');
  var ttsEngineRadios = $$('input[name="ttsEngine"]');
  var keyInput = $('#deepseekKey');
  var autoReadInput = $('#autoRead');
  var btnVersion = $('#btnVersion');
  var versionLabel = $('#versionLabel');
  var versionSheet = $('#versionSheet');
  var versionBackdrop = $('#versionBackdrop');
  var variantList = $('#variantList');

  function updateKeyWarning() {
    if (!keyWarning) return;
    keyWarning.hidden = !((activeVariant().requireAI || cfg.engine === 'ai') && !cfg.key);
  }

  function updateSettingsSections() {
    var v = activeVariant();
    if (engineField) engineField.hidden = v.requireAI;
    if (forcedEngineField) forcedEngineField.hidden = !v.requireAI;
    if (forcedEngineTitle && v.aiTitle) forcedEngineTitle.textContent = v.aiTitle;
    if (forcedEngineDesc && v.aiDesc) forcedEngineDesc.textContent = v.aiDesc;
  }

  function applyVariant() {
    var v = activeVariant();
    cfg.variant = v.id;
    document.documentElement.setAttribute('data-theme', v.theme);
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', v.theme === 'red' ? '#8e1414' : '#f6f2ec');
    if (versionLabel) versionLabel.textContent = v.label;
    updateSettingsSections();
    updateKeyWarning();
  }

  function renderVariantList() {
    variantList.innerHTML = '';
    VARIANTS.forEach(function (v) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'variant-item' + (v.id === cfg.variant ? ' active' : '');
      b.setAttribute('data-variant', v.id);
      var text = document.createElement('span');
      text.className = 'variant-text';
      var strong = document.createElement('strong');
      strong.textContent = v.label;
      var small = document.createElement('small');
      small.textContent = v.desc;
      text.appendChild(strong);
      text.appendChild(small);
      var check = document.createElement('span');
      check.className = 'variant-check';
      check.setAttribute('aria-hidden', 'true');
      check.textContent = '✓';
      b.appendChild(text);
      b.appendChild(check);
      b.addEventListener('click', function () { chooseVariant(v.id); });
      variantList.appendChild(b);
    });
  }

  function openVersionSheet() {
    renderVariantList();
    versionBackdrop.hidden = false;
    versionSheet.hidden = false;
    btnVersion.setAttribute('aria-expanded', 'true');
  }
  function closeVersionSheet() {
    if (versionBackdrop) versionBackdrop.hidden = true;
    if (versionSheet) versionSheet.hidden = true;
    if (btnVersion) btnVersion.setAttribute('aria-expanded', 'false');
  }
  function chooseVariant(id) {
    closeVersionSheet();
    if (cfg.variant === id) return;
    cfg.variant = id;
    store.set('variant', id);
    applyVariant();
    // 把当前已有的文字/照片立即按新版本重新翻译
    if (textInput.value.trim()) {
      tState.lastKey = '';
      ++tState.seq;
      translateTextTab(true);
    }
    if (photoResult && !photoResult.hidden && ocrText.value.trim()) translateOcr();
  }

  function openSettings() {
    engineRadios.forEach(function (r) { r.checked = r.value === cfg.engine; });
    ttsEngineRadios.forEach(function (r) { r.checked = r.value === cfg.ttsEngine; });
    keyInput.value = cfg.key;
    autoReadInput.checked = cfg.autoRead;
    if (deepseekVoiceSelect) deepseekVoiceSelect.value = cfg.ttsVoice;
    renderVoiceOptions();
    if (voiceZhSelect) voiceZhSelect.value = cfg.voiceZh;
    if (voiceJaSelect) voiceJaSelect.value = cfg.voiceJa;
    if (speechRateInput) speechRateInput.value = String(Math.max(0.6, Math.min(1.6, cfg.rate)));
    updateRateLabel();
    updateSettingsSections();
    updateKeyWarning();
    sheetBackdrop.hidden = false;
    settingsSheet.hidden = false;
  }
  function closeSettings() {
    var v = activeVariant();
    cfg.key = keyInput.value.trim();
    if (!v.requireAI) {
      var picked = engineRadios.filter(function (r) { return r.checked; })[0];
      cfg.engine = picked ? picked.value : 'free';
      if (cfg.engine === 'ai' && !cfg.key) {
        cfg.engine = 'free';
        toast('未填写 API Key，已使用免费引擎');
      }
    }
    cfg.autoRead = autoReadInput.checked;
    var ttsPick = ttsEngineRadios.filter(function (r) { return r.checked; })[0];
    cfg.ttsEngine = ttsPick ? ttsPick.value : 'deepseek';
    if (deepseekVoiceSelect) cfg.ttsVoice = deepseekVoiceSelect.value;
    if (voiceZhSelect && voiceZhSelect.options.length > 1) cfg.voiceZh = voiceZhSelect.value;
    if (voiceJaSelect && voiceJaSelect.options.length > 1) cfg.voiceJa = voiceJaSelect.value;
    if (speechRateInput) {
      var rate = Number(speechRateInput.value);
      if (!isNaN(rate)) cfg.rate = Math.max(0.6, Math.min(1.6, rate));
    }
    store.set('engine', cfg.engine);
    store.set('key', cfg.key);
    store.set('autoRead', cfg.autoRead ? '1' : '0');
    store.set('voiceZh', cfg.voiceZh || '');
    store.set('voiceJa', cfg.voiceJa || '');
    store.set('rate', String(cfg.rate));
    store.set('ttsEngine', cfg.ttsEngine);
    store.set('ttsVoice', cfg.ttsVoice || 'auto');
    sheetBackdrop.hidden = true;
    settingsSheet.hidden = true;
    updateKeyWarning();
  }
  $('#btnSettings').addEventListener('click', function () { primeTTS(); closeVersionSheet(); openSettings(); });
  $('#settingsDone').addEventListener('click', closeSettings);
  sheetBackdrop.addEventListener('click', closeSettings);
  if (keyWarning) keyWarning.addEventListener('click', openSettings);
  btnVersion.addEventListener('click', openVersionSheet);
  versionBackdrop.addEventListener('click', closeVersionSheet);
  $('#versionClose').addEventListener('click', closeVersionSheet);

  // ============================================================
  // 安装提示 / 在线状态
  // ============================================================
  var standalone = window.navigator.standalone === true || window.matchMedia('(display-mode: standalone)').matches;
  var isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent)
    || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  var installTip = $('#installTip');
  if (isIOS && !standalone && !store.get('tipDismissed', '')) installTip.hidden = false;
  $('#installTipClose').addEventListener('click', function () {
    installTip.hidden = true;
    store.set('tipDismissed', '1');
  });

  function updateOnline() {
    $('#offlineBar').hidden = navigator.onLine;
  }
  window.addEventListener('online', updateOnline);
  window.addEventListener('offline', updateOnline);
  updateOnline();

  // 首次触摸时预热 iOS 的朗读通道
  document.addEventListener('pointerdown', function once() {
    primeTTS();
    primeAudio();
    document.removeEventListener('pointerdown', once);
  }, { once: true, passive: true });
  document.addEventListener('pointerdown', function () {
    if (audioCtx && audioCtx.state === 'suspended') primeAudio();
  }, { passive: true });

  // ============================================================
  // Service Worker
  // ============================================================
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('./sw.js').catch(function () {});
    });
  }

  // ============================================================
  // 初始化
  // ============================================================
  // 水印：铺满整个视口的浅色斜向重复文字
  (function buildWatermark() {
    var layer = $('#watermarkInner');
    if (!layer) return;
    var frag = document.createDocumentFragment();
    for (var i = 0; i < 120; i++) {
      var span = document.createElement('span');
      span.textContent = '蔡星光牛逼';
      frag.appendChild(span);
    }
    layer.appendChild(frag);
  })();

  applyVariant();
  setTextDir('zh');
  updateMicButtons();
  showView('text');
})();
