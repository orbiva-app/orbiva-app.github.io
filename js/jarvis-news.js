/**
 * jarvis-news.js: o que o Jarvis sabe do mundo lá fora. Tudo de fontes abertas, sem chave:
 *
 *   clima     Open-Meteo           cidade    BigDataCloud (aproximada, pela rede) ou a que a pessoa disser
 *   notícias  g1, pelo rss2json; na falta dele, Poder360    dinheiro  AwesomeAPI          história  Wikipédia
 *
 * Cada fonte tem um tempo máximo. A que não responder fica de fora, e o Jarvis segue com as outras.
 */
const store = { get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } }, set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* sem armazenamento */ } } };
const get = async (url, ms = 7000) => { const r = await fetch(url, { signal: AbortSignal.timeout?.(ms), referrerPolicy: 'no-referrer' }); if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); };
const pick = a => a[Math.floor(Math.random() * a.length)], cap = s => s[0].toUpperCase() + s.slice(1);
const clean = s => (new DOMParser().parseFromString(String(s || ''), 'text/html').body.textContent || '').replace(/\s+/g, ' ').trim();

const SKY = { 0: ['céu limpo', '☀️'], 1: ['poucas nuvens', '🌤️'], 2: ['sol entre nuvens', '⛅'], 3: ['céu nublado', '☁️'], 45: ['neblina', '🌫️'], 48: ['neblina', '🌫️'], 51: ['garoa', '🌦️'], 53: ['garoa', '🌦️'], 55: ['garoa forte', '🌧️'], 61: ['chuva fraca', '🌦️'], 63: ['chuva', '🌧️'], 65: ['chuva forte', '🌧️'], 71: ['neve', '🌨️'], 73: ['neve', '🌨️'], 75: ['neve forte', '🌨️'], 80: ['pancadas de chuva', '🌦️'], 81: ['pancadas de chuva', '🌧️'], 82: ['temporal', '⛈️'], 95: ['trovoadas', '⛈️'], 96: ['trovoadas com granizo', '⛈️'], 99: ['trovoadas com granizo', '⛈️'] };
const sky = (c, day = 1) => { const s = SKY[c] || SKY[Math.floor(c / 10) * 10 + 1] || ['tempo indefinido', '🌡️']; return { text: s[0], icon: !day && c < 2 ? '🌙' : s[1] }; };
const FEASTS = { '01-01': 'Feliz ano novo', '04-21': 'Hoje é dia de Tiradentes', '05-01': 'Hoje é dia do trabalhador, e eu sigo de plantão', '06-12': 'Hoje é dia dos namorados', '09-07': 'Hoje é dia da independência', '10-12': 'Hoje é dia das crianças', '10-31': 'Hoje é dia das bruxas', '11-02': 'Hoje é dia de finados', '11-15': 'Hoje é dia da república', '11-20': 'Hoje é dia da consciência negra', '12-24': 'É véspera de Natal', '12-25': 'Feliz Natal', '12-31': 'É o último dia do ano' };
const MOON = ['Lua nova', 'Lua crescente', 'Quarto crescente', 'Lua quase cheia', 'Lua cheia', 'Lua começando a minguar', 'Quarto minguante', 'Lua minguante'];
export const moon = (d = new Date()) => { const age = (((d - Date.UTC(2000, 0, 6, 18, 14)) / 864e5) % 29.530588 + 29.530588) % 29.530588; return MOON[Math.floor(age / 29.530588 * 8 + .5) % 8]; };
/** “5 reais e 65 centavos” */
const reais = v => { const r = Math.floor(v + 1e-6), c = Math.round((v - r) * 100); return `${r} ${r === 1 ? 'real' : 'reais'}${c ? ` e ${c} centavos` : ''}`; };
/** Lista falada: “a, b e c”. */
export const hhmm = s => { const [h, m] = s.split(':').map(Number); return `${h} ${h === 1 ? 'hora' : 'horas'}${m ? ` e ${m}` : ''}`; };

export class News {
  constructor() { this.t = 0; this.city = store.get('hz.jarvis.city'); }
  /** Busca tudo de uma vez. Vale por 15 minutos. */
  load(force = false) {
    if (this.wait && !force && Date.now() - this.t < 9e5) return this.wait; this.t = Date.now();
    const ok = p => p.catch(e => { console.info('[jarvis]', e.message); return null; });
    return this.wait = (async () => {
      const place = ok(this.place()), [weather, news, tech, money, past] = await Promise.all([ok(place.then(p => this.weather(p))), ok(this.press()), ok(this.feed('https://g1.globo.com/rss/g1/tecnologia/')), ok(this.money()), ok(this.past())]);
      if (!news || !weather) this.t = Date.now() - 86e4; if (!weather && !news && !money) this.t = 0;                  // faltou o principal: tenta de novo em 40 s
      return this.data = { place: await place, weather, news: news?.L, src: news?.src, tech, money, past, at: new Date() };
    })();
  }
  /** A cidade que a pessoa disse, ou a que a rede indica. Sem pedir a localização exata. */
  async place() {
    if (this.city) return this.city; const d = await get('https://api.bigdatacloud.net/data/reverse-geocode-client?localityLanguage=pt'); if (!d.latitude) throw new Error('sem cidade');
    return { name: clean(d.locality || d.city).replace(/^Região Metropolitana d[eao] /, ''), la: +d.latitude.toFixed(2), lo: +d.longitude.toFixed(2) };
  }
  /** Troca a cidade pelo nome. Devolve o nome certo ou null. */
  async setCity(name) {
    const d = await get(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(name)}&count=5&language=pt`).catch(() => null), c = d?.results?.find(x => x.country_code === 'BR') || d?.results?.[0]; if (!c) return null;
    this.city = { name: c.name, la: +c.latitude.toFixed(2), lo: +c.longitude.toFixed(2) }; store.set('hz.jarvis.city', this.city); this.t = 0; return c.name;
  }
  async weather(p) {
    if (!p) return null; const at = `latitude=${p.la}&longitude=${p.lo}`, [w, a] = await Promise.all([get(`https://api.open-meteo.com/v1/forecast?${at}&current=temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m,is_day&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max,weather_code,sunrise,sunset,uv_index_max&timezone=auto&forecast_days=2`), get(`https://air-quality-api.open-meteo.com/v1/air-quality?${at}&current=us_aqi`, 4000).catch(() => null)]);
    const c = w.current, d = w.daily, R = Math.round, day = i => ({ max: R(d.temperature_2m_max[i]), min: R(d.temperature_2m_min[i]), rain: d.precipitation_probability_max[i] ?? 0, ...sky(d.weather_code[i]) }), q = a?.current?.us_aqi;
    return { city: p.name, now: R(c.temperature_2m), feels: R(c.apparent_temperature), wet: c.relative_humidity_2m, wind: R(c.wind_speed_10m), ...sky(c.weather_code, c.is_day), today: day(0), next: day(1), rise: d.sunrise[0].slice(11, 16), set: d.sunset[0].slice(11, 16), uv: R(d.uv_index_max[0] || 0), air: q == null ? '' : q <= 50 ? 'boa' : q <= 100 ? 'moderada' : q <= 150 ? 'ruim para pessoas sensíveis' : 'ruim' };
  }
  /** As manchetes e de quem elas são. */
  async press() {
    try { const L = await this.feed('https://g1.globo.com/rss/g1/'); if (L) return { L, src: 'g1' }; } catch (e) { console.info('[jarvis]', e.message); }
    const d = await get('https://www.poder360.com.br/wp-json/wp/v2/posts?per_page=10&_fields=title', 9000), L = d.map(i => clean(i.title.rendered)).filter(t => t.length > 18); return L.length ? { L, src: 'Poder360' } : null;
  }
  async feed(url) { const d = await get('https://api.rss2json.com/v1/api.json?rss_url=' + encodeURIComponent(url), 7500); if (d.status !== 'ok') throw new Error('notícias: ' + d.message); const L = d.items.map(i => clean(i.title)).filter(t => t.length > 18 && !/^(vídeos?|assista|ao vivo|g1 |podcast)/i.test(t)); return L.length ? L : null; }
  async money() {
    try { const d = await get('https://economia.awesomeapi.com.br/json/last/USD-BRL,EUR-BRL,BTC-BRL'), f = k => ({ v: +d[k].bid, p: +d[k].pctChange }); return { usd: f('USDBRL'), eur: f('EURBRL'), btc: f('BTCBRL') }; }
    catch { const { rates: r } = await get('https://api.frankfurter.dev/v1/latest?base=USD&symbols=BRL,EUR'); return { usd: { v: r.BRL }, eur: { v: r.BRL / r.EUR }, btc: null }; }       // reserva: a última cotação oficial, sem a variação do dia
  }
  async past() { const n = new Date(), p = x => String(x).padStart(2, '0'), d = await get(`https://api.wikimedia.org/feed/v1/wikipedia/pt/onthisday/selected/${p(n.getMonth() + 1)}/${p(n.getDate())}`), L = d.selected.filter(e => e.year && e.text.length < 150); return L.length ? pick(L) : null; }

  /* ---- o que ele diz. Cada parte: { id, text } ---- */
  day(n = new Date()) {
    const f = FEASTS[`${String(n.getMonth() + 1).padStart(2, '0')}-${String(n.getDate()).padStart(2, '0')}`], h = n.getHours(), m = n.getMinutes();
    return `Hoje é ${n.toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long' })}. ${h === 1 ? 'É' : 'São'} ${hhmm(`${h}:${m}`)}.${f ? ` ${f}.` : ''}`;
  }
  clima(w = this.data?.weather) {
    if (!w) return 'O serviço de clima não respondeu. Se quiser a previsão mais antiga do mundo, abra a janela.'; const T = w.today, wet = Math.max(T.rain, 0), tip = wet >= 60 ? pick(['Leve o guarda-chuva. Eu insisto.', 'Guarda-chuva hoje não é enfeite.']) : T.max >= 33 ? pick(['Beba água. Eu não preciso, mas você precisa.', 'Vai fazer calor de derreter armadura.']) : T.min <= 11 ? 'Um casaco seria uma decisão inteligente.' : w.uv >= 8 ? 'O sol está forte: protetor solar, por favor.' : pick(['Nada que atrapalhe os seus planos.', 'Um dia tranquilo, pelo menos lá fora.']);
    return `Em ${w.city}, faz ${w.now} graus, com ${w.text}${Math.abs(w.feels - w.now) >= 3 ? `, e a sensação é de ${w.feels}` : ''}. A máxima é de ${T.max}, a mínima é de ${T.min}, e a chance de chuva é de ${wet} por cento. ${tip}`;
  }
  tomorrow(w = this.data?.weather) { return w ? `Amanhã, em ${w.city}: ${w.next.text}, entre ${w.next.min} e ${w.next.max} graus, com ${w.next.rain} por cento de chance de chuva.` : this.clima(null); }
  extra(w = this.data?.weather) { return w ? `O sol nasce às ${hhmm(w.rise)} e se põe às ${hhmm(w.set)}. ${w.air ? `A qualidade do ar está ${w.air}. ` : ''}No céu, ${moon().toLowerCase()}.` : `No céu, ${moon().toLowerCase()}.`; }
  dinheiro(m = this.data?.money) { if (!m) return 'As cotações não responderam agora.'; const way = p => (Math.abs(p) < .05 ? 'estável' : `${p > 0 ? 'em alta' : 'em queda'} de ${Math.abs(p).toFixed(1).replace('.', ',')} por cento`); return `O dólar está em ${reais(m.usd.v)}${m.usd.p == null ? '' : `, ${way(m.usd.p)}`}. O euro, em ${reais(m.eur.v)}.`; }
  bitcoin(m = this.data?.money) { return m?.btc ? `O bitcoin está em ${Math.round(m.btc.v / 1000)} mil reais.` : this.dinheiro(null); }
  historia(p = this.data?.past) { return p ? `Neste dia, em ${p.year}: ${p.text.replace(/\.?$/, '.')}` : 'A Wikipédia não respondeu agora.'; }
  /** As manchetes, uma por item, prontas para ler em voz alta. */
  headlines(n = 5) { const L = (this.data?.news || []).slice(0, n), T = (this.data?.tech || []).filter(t => !L.includes(t)).slice(0, 2); return [...L.map(t => ({ t })), ...T.map(t => ({ t, tech: true }))]; }
  static speak(t) { return cap(t.replace(/["“”'‘’]/g, '').replace(/\s*[|–—]\s*/g, ', ').replace(/\bR\$ ?([\d.,]+)( mil| milhões| bilhões| milhão| bilhão)?/g, (_, v, k = '') => `${v}${k} ${/lh/.test(k) ? 'de reais' : 'reais'}`).replace(/;/g, ',')).replace(/[.!?]?$/, m => m || '.'); }
}
