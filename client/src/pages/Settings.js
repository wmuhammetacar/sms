import React, { useState, useEffect } from 'react';
import API from '../utils/api';
import toast from 'react-hot-toast';
import Icon from '../components/Icon';

const PROVIDER_LABELS = {
  netgsm: 'Netgsm',
  twilio: 'Twilio',
  textbelt: 'Textbelt',
  mock: 'Mock (test — gerçek SMS göndermez)',
};

const SCOPE_OPTIONS = [
  { value: 'send', label: 'SMS Gönderme' },
  { value: 'otp', label: 'Doğrulama (OTP)' },
  { value: 'reports', label: 'Raporlar' },
  { value: 'consent', label: 'Rıza Yönetimi' },
];

const tabs = [
  { id: 'sms', label: 'SMS Ayarları' },
  { id: 'headers', label: 'Mesaj Başlıkları' },
  { id: 'senders', label: 'Gönderici Başlıkları' },
  { id: 'simbank', label: 'SIM Bank' },
  { id: 'keys', label: 'API Anahtarları' },
  { id: 'endpoints', label: 'Event Webhook' },
  { id: 'balance', label: 'Bakiye Geçmişi' },
];

function Settings() {
  const [tab, setTab] = useState('sms');

  const [loading, setLoading] = useState(true);
  const [smsPerCredit, setSmsPerCredit] = useState('1');
  const [provider, setProvider] = useState(null);

  const [senderIds, setSenderIds] = useState([]);
  const [senderRotation, setSenderRotation] = useState('none');
  const [newSenderId, setNewSenderId] = useState('');
  const [senderLoading, setSenderLoading] = useState(false);

  const [simCards, setSimCards] = useState([]);
  const [simRotation, setSimRotation] = useState('none');
  const [simLoading, setSimLoading] = useState(false);
  const [simForm, setSimForm] = useState({ phone: '', operator: '', label: '', provider: 'twilio', api_key: '', api_secret: '', from_number: '', api_url: '' });

  const [msgHeaders, setMsgHeaders] = useState([]);
  const [autoHeader, setAutoHeader] = useState(false);
  const [autoHeaderLines, setAutoHeaderLines] = useState(3);
  const [newHeaderText, setNewHeaderText] = useState('');
  const [headerLoading, setHeaderLoading] = useState(false);

  const [keys, setKeys] = useState([]);
  const [keyLoading, setKeyLoading] = useState(false);
  const [showCreateKey, setShowCreateKey] = useState(false);
  const [keyForm, setKeyForm] = useState({ name: '', scopes: [...SCOPE_OPTIONS.map((s) => s.value)], dailyCreditCap: '', expiresInSeconds: '', allowedIps: '', enableHmac: false });
  const [newKey, setNewKey] = useState(null);

  const [balanceData, setBalanceData] = useState(null);

  const [endpoints, setEndpoints] = useState([]);
  const [epLoading, setEpLoading] = useState(false);
  const [showCreateEp, setShowCreateEp] = useState(false);
  const [epForm, setEpForm] = useState({ name: '', url: '', events: 'otp.verified,delivery.updated' });
  const [newEp, setNewEp] = useState(null);

  useEffect(() => {
    if (tab === 'sms') {
      setLoading(true);
      Promise.all([
        API.get('/sms/settings'),
        API.get('/sms/provider').catch(() => ({ data: null })),
      ])
        .then(([settingsRes, providerRes]) => {
          const sms = settingsRes.data.find((s) => s.key === 'sms_per_credit');
          if (sms) setSmsPerCredit(sms.value);
          setProvider(providerRes.data);
        })
        .finally(() => setLoading(false));
    } else if (tab === 'keys') {
      loadKeys();
    } else if (tab === 'senders') {
      loadSenderIds();
    } else if (tab === 'headers') {
      loadMessageHeaders();
    } else if (tab === 'simbank') {
      loadSimCards();
    } else if (tab === 'endpoints') {
      loadEndpoints();
    } else if (tab === 'balance') {
      loadBalance();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab]);

  const loadEndpoints = () => {
    setEpLoading(true);
    API.get('/integrations/endpoints')
      .then((res) => setEndpoints(res.data))
      .finally(() => setEpLoading(false));
  };

  const handleCreateEp = async (e) => {
    e.preventDefault();
    if (!epForm.name.trim() || !epForm.url.trim()) return toast.error('Ad ve URL zorunludur');
    try {
      const res = await API.post('/integrations/endpoints', epForm);
      setNewEp(res.data);
      setShowCreateEp(false);
      setEpForm({ name: '', url: '', events: 'otp.verified,delivery.updated' });
      loadEndpoints();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Oluşturma başarısız');
    }
  };

  const handleDeleteEp = async (ep) => {
    if (!window.confirm(`"${ep.name}" uç noktasını silmek istediğinize emin misiniz?`)) return;
    try {
      await API.delete(`/integrations/endpoints/${ep.id}`);
      toast.success('Uç silindi');
      loadEndpoints();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Silme başarısız');
    }
  };

  const handleToggleEp = async (ep) => {
    try {
      await API.put(`/integrations/endpoints/${ep.id}`, { is_active: ep.is_active ? false : true });
      toast.success('Uç durumu güncellendi');
      loadEndpoints();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Güncelleme başarısız');
    }
  };

  const loadKeys = () => {
    setKeyLoading(true);
    API.get('/integrations/keys')
      .then((res) => setKeys(res.data))
      .finally(() => setKeyLoading(false));
  };

  const loadBalance = () => {
    setLoading(true);
    API.get('/sms/balance')
      .then((res) => setBalanceData(res.data))
      .finally(() => setLoading(false));
  };

  const loadSenderIds = () => {
    setSenderLoading(true);
    API.get('/sms/sender-ids')
      .then((res) => {
        setSenderIds(res.data.senderIds || []);
        setSenderRotation(res.data.rotation || 'none');
      })
      .finally(() => setSenderLoading(false));
  };

  const handleAddSenderId = () => {
    const trimmed = newSenderId.trim();
    if (!trimmed || trimmed.length > 11) return toast.error('Geçerli bir gönderici adı girin (en fazla 11 karakter)');
    if (senderIds.includes(trimmed)) return toast.error('Bu gönderici zaten Havuzda');
    const updated = [...senderIds, trimmed];
    setSenderIds(updated);
    setNewSenderId('');
    saveSenderIds(updated, senderRotation);
  };

  const handleRemoveSenderId = (id) => {
    const updated = senderIds.filter((s) => s !== id);
    setSenderIds(updated);
    saveSenderIds(updated, senderRotation);
  };

  const handleRotationChange = (val) => {
    setSenderRotation(val);
    saveSenderIds(senderIds, val);
  };

  const saveSenderIds = (ids, rotation) => {
    API.put('/sms/sender-ids', { senderIds: ids, rotation })
      .then(() => toast.success('Gönderici başlıkları güncellendi'))
      .catch(() => toast.error('Güncelleme başarısız'));
  };

  const loadMessageHeaders = () => {
    setHeaderLoading(true);
    API.get('/sms/message-headers')
      .then((res) => {
        setMsgHeaders(res.data.headers || []);
        setAutoHeader(res.data.autoHeader || false);
        setAutoHeaderLines(res.data.autoHeaderLines || 3);
      })
      .finally(() => setHeaderLoading(false));
  };

  const handleAddHeader = async () => {
    const trimmed = newHeaderText.trim();
    if (!trimmed) return toast.error('Başlık metni zorunludur');
    if (trimmed.length > 100) return toast.error('Başlık en fazla 100 karakter olabilir');
    try {
      await API.post('/sms/message-headers', { text: trimmed });
      toast.success('Başlık eklendi');
      setNewHeaderText('');
      loadMessageHeaders();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Ekleme başarısız');
    }
  };

  const handleRemoveHeader = async (id) => {
    try {
      await API.delete(`/sms/message-headers/${id}`);
      toast.success('Başlık silindi');
      loadMessageHeaders();
    } catch (err) {
      toast.error('Silme başarısız');
    }
  };

  const handleToggleAutoHeader = async (val) => {
    setAutoHeader(val);
    try {
      await API.put('/sms/auto-header', { enabled: val, lines: autoHeaderLines });
      toast.success('Otomatik başlık güncellendi');
    } catch (err) {
      toast.error('Güncelleme başarısız');
    }
  };

  const handleHeaderLinesChange = async (val) => {
    setAutoHeaderLines(val);
    try {
      await API.put('/sms/auto-header', { enabled: autoHeader, lines: val });
    } catch (err) {
      toast.error('Güncelleme başarısız');
    }
  };

  const previewHeader = () => {
    if (msgHeaders.length === 0) return 'Henüz başlık eklenmemiş';
    const random = msgHeaders[Math.floor(Math.random() * msgHeaders.length)];
    const emptyLines = '\n'.repeat(autoHeaderLines);
    return `${random.text}${emptyLines}Örnek mesajınız buraya yazılacak...`;
  };

  const loadSimCards = () => {
    setSimLoading(true);
    API.get('/sms/sim-cards')
      .then((res) => {
        setSimCards(res.data.simCards || []);
        setSimRotation(res.data.rotation || 'none');
      })
      .finally(() => setSimLoading(false));
  };

  const handleAddSim = async (e) => {
    e.preventDefault();
    if (!simForm.phone.trim()) return toast.error('Telefon numarası zorunludur');
    try {
      await API.post('/sms/sim-cards', simForm);
      toast.success('SIM kartı eklendi');
      setSimForm({ phone: '', operator: '', label: '', provider: 'twilio', api_key: '', api_secret: '', from_number: '', api_url: '' });
      loadSimCards();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Ekleme başarısız');
    }
  };

  const handleRemoveSim = async (id) => {
    if (!window.confirm('Bu SIM kartını silmek istediğinize emin misiniz?')) return;
    try {
      await API.delete(`/sms/sim-cards/${id}`);
      toast.success('SIM kartı silindi');
      loadSimCards();
    } catch (err) {
      toast.error('Silme başarısız');
    }
  };

  const handleToggleSim = async (sim) => {
    try {
      await API.put(`/sms/sim-cards/${sim.id}`, { is_active: sim.is_active ? false : true });
      toast.success('SIM durumu güncellendi');
      loadSimCards();
    } catch (err) {
      toast.error('Güncelleme başarısız');
    }
  };

  const handleSimRotationChange = async (val) => {
    setSimRotation(val);
    try {
      await API.put('/sms/sim-rotation', { rotation: val });
      toast.success('SIM rotasyonu güncellendi');
    } catch (err) {
      toast.error('Güncelleme başarısız');
    }
  };

  const handleSave = async (e) => {
    e.preventDefault();
    try {
      await API.put('/sms/settings', { key: 'sms_per_credit', value: smsPerCredit });
      toast.success('Ayar güncellendi');
    } catch (err) {
      toast.error('Güncelleme başarısız');
    }
  };

  const toggleScope = (value) => {
    setKeyForm((f) => {
      const has = f.scopes.includes(value);
      return { ...f, scopes: has ? f.scopes.filter((s) => s !== value) : [...f.scopes, value] };
    });
  };

  const handleCreateKey = async (e) => {
    e.preventDefault();
    if (!keyForm.name.trim()) return toast.error('Anahtar adı zorunludur');
    if (keyForm.scopes.length === 0) return toast.error('En az bir yetki seçin');
    try {
      const body = {
        name: keyForm.name,
        scopes: keyForm.scopes.join(','),
        daily_credit_cap: keyForm.dailyCreditCap === '' ? null : Number(keyForm.dailyCreditCap),
        expires_in_seconds: keyForm.expiresInSeconds === '' ? null : Number(keyForm.expiresInSeconds),
        allowed_ips: keyForm.allowedIps.trim(),
        enable_hmac: keyForm.enableHmac,
      };
      const res = await API.post('/integrations/keys', body);
      setNewKey(res.data);
      setShowCreateKey(false);
      setKeyForm({ name: '', scopes: [...SCOPE_OPTIONS.map((s) => s.value)], dailyCreditCap: '', expiresInSeconds: '', allowedIps: '', enableHmac: false });
      loadKeys();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Oluşturma başarısız');
    }
  };

  const handleRevokeKey = async (key) => {
    if (!window.confirm(`"${key.name}" anahtarını iptal etmek istediğinize emin misiniz?`)) return;
    try {
      await API.post(`/integrations/keys/${key.id}/revoke`);
      toast.success('Anahtar iptal edildi');
      loadKeys();
    } catch (err) {
      toast.error(err.response?.data?.error || 'İptal başarısız');
    }
  };

  const handleRotateKey = async (key) => {
    if (!window.confirm(`"${key.name}" anahtarını döndürmek/yenilemek istediğinize emin misiniz? Eski anahtar geçiş süresi (grace period) dolduğunda devre dışı kalacaktır.`)) return;
    try {
      const res = await API.post(`/integrations/keys/${key.id}/rotate`);
      toast.success('Anahtar yenilendi');
      setNewKey(res.data);
      loadKeys();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Rotasyon başarısız');
    }
  };

  if (loading && tab !== 'keys') return <div className="loading-screen"><div className="spinner"></div></div>;

  return (
    <div>
      <div className="page-header">
        <div>
          <h2 className="page-title">Sistem Ayarları</h2>
        </div>
      </div>

      <div className="tabs" style={{ marginBottom: 20 }}>
        {tabs.map((t) => (
          <button
            key={t.id}
            className={`tab-btn ${tab === t.id ? 'active' : ''}`}
            onClick={() => setTab(t.id)}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === 'sms' && (
        <>
          {provider && (
            <div className="card" style={{ maxWidth: 500, marginBottom: 20 }}>
              <div className="card-header">
                <h3 className="card-title">SMS Sağlayıcısı</h3>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <div>
                  <div style={{ fontSize: 16, fontWeight: 600 }}>{PROVIDER_LABELS[provider.active] || provider.active}</div>
                  <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
                    Aktif sağlayıcı ve kimlik bilgileri sunucudaki .env dosyasından yönetilir.
                  </div>
                </div>
                <span className={`badge ${provider.configured ? 'badge-success' : 'badge-danger'}`}>
                  {provider.configured ? 'Yapılandırılmış' : 'Eksik yapılandırma'}
                </span>
              </div>
              {!provider.configured && provider.active !== 'mock' && (
                <div className="form-hint text-danger" style={{ marginTop: 12 }}>
                  Bu sağlayıcının kimlik bilgileri eksik. Gerçek SMS gönderimi için .env dosyasını tamamlayın.
                </div>
              )}
            </div>
          )}

          <div className="card" style={{ maxWidth: 500 }}>
            <form onSubmit={handleSave}>
              <div className="form-group">
                <label className="form-label">SMS Başına Kredi (Kullanılan kredi miktarı her SMS için)</label>
                <input
                  className="form-input"
                  type="number"
                  value={smsPerCredit}
                  onChange={(e) => setSmsPerCredit(e.target.value)}
                  min="0.1"
                  step="0.1"
                  required
                />
                <div className="form-hint">1 = her SMS 1 kredi, 0.5 = 2 SMS 1 kredi. Kullanıcıya özel fiyat Kullanıcılar sayfasından set edilebilir.</div>
              </div>
              <button type="submit" className="btn btn-primary">Kaydet</button>
            </form>
          </div>
        </>
      )}

      {tab === 'headers' && (
        <div className="card" style={{ maxWidth: 600 }}>
          <div className="card-header">
            <h3 className="card-title">Otomatik Mesaj Başlıkları</h3>
          </div>
          <p className="form-hint" style={{ marginBottom: 16 }}>
            Mesajlarınızın başına rastgele samimi bir başlık eklenir, ardından boşluk bırakılır ve asıl mesajınız yazılır. Böylece SMS kişisel görünür.
          </p>
          {headerLoading ? (
            <div style={{ textAlign: 'center', padding: 40 }}><div className="spinner"></div></div>
          ) : (
            <>
              <div className="form-group">
                <label className="form-label">Otomatik Başlık</label>
                <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 12 }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={autoHeader}
                      onChange={(e) => handleToggleAutoHeader(e.target.checked)}
                    />
                    <span>Aktif</span>
                  </label>
                  {autoHeader && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <label style={{ fontSize: 13 }}>Boşluk satırı:</label>
                      <input
                        className="form-input"
                        type="number"
                        min="1"
                        max="10"
                        value={autoHeaderLines}
                        onChange={(e) => handleHeaderLinesChange(parseInt(e.target.value) || 3)}
                        style={{ width: 60 }}
                      />
                    </div>
                  )}
                </div>
              </div>

              <div className="form-group">
                <label className="form-label">Yeni Başlık Ekle</label>
                <div style={{ display: 'flex', gap: 8, marginBottom: 8 }}>
                  <input
                    className="form-input"
                    value={newHeaderText}
                    onChange={(e) => setNewHeaderText(e.target.value)}
                    onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), handleAddHeader())}
                    placeholder="ör: Seni çok özledim"
                    maxLength={100}
                    style={{ flex: 1 }}
                  />
                  <button type="button" className="btn btn-primary" onClick={handleAddHeader}>Ekle</button>
                </div>
              </div>

              <div className="form-group">
                <label className="form-label">Başlık Havuzu ({msgHeaders.length})</label>
                {msgHeaders.length === 0 ? (
                  <div className="empty-state" style={{ padding: 20 }}>
                    <p style={{ color: 'var(--text-secondary)' }}>Henüz başlık eklenmemiş.</p>
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {msgHeaders.map((h) => (
                      <div key={h.id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '8px 12px', background: 'var(--bg-secondary)', borderRadius: 6 }}>
                        <span>{h.text}</span>
                        <button className="btn btn-sm btn-danger" onClick={() => handleRemoveHeader(h.id)}>Sil</button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {autoHeader && msgHeaders.length > 0 && (
                <div className="form-group">
                  <label className="form-label">Önizleme</label>
                  <div style={{ padding: 12, background: 'var(--bg-secondary)', borderRadius: 6, whiteSpace: 'pre-line', fontFamily: 'monospace', fontSize: 13, lineHeight: 1.6 }}>
                    {previewHeader()}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      )}

      {tab === 'senders' && (
        <div className="card" style={{ maxWidth: 600 }}>
          <div className="card-header">
            <h3 className="card-title">Gönderici Başlığı Havuzu</h3>
          </div>
          <p className="form-hint" style={{ marginBottom: 16 }}>
            Kampanya gönderirken gönderici başlığı seçilmediyse bu havuzdan otomatik seçilir. Rastgele (random) modunda her kampanya için farklı bir başlık seçilir.
          </p>
          {senderLoading ? (
            <div style={{ textAlign: 'center', padding: 40 }}><div className="spinner"></div></div>
          ) : (
            <>
              <div className="form-group">
                <label className="form-label">Rotasyon Modu</label>
                <select
                  className="form-select"
                  value={senderRotation}
                  onChange={(e) => handleRotationChange(e.target.value)}
                >
                  <option value="none">Kapalı (sadece elle seçilen başlık kullanılır)</option>
                  <option value="random">Rastgele (her kampanya için havuzdan rastgele seçim)</option>
                </select>
              </div>

              <div className="form-group">
                <label className="form-label">Havuz ({senderIds.length} başlık)</label>
                <div style={{ display: 'flex', gap: 8, marginBottom: 8 }}>
                  <input
                    className="form-input"
                    value={newSenderId}
                    onChange={(e) => setNewSenderId(e.target.value)}
                    onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), handleAddSenderId())}
                    placeholder="örn: Firmam (en fazla 11 karakter)"
                    maxLength={11}
                    style={{ flex: 1 }}
                  />
                  <button type="button" className="btn btn-primary" onClick={handleAddSenderId}>
                    Ekle
                  </button>
                </div>
                {senderIds.length === 0 ? (
                  <div className="empty-state" style={{ padding: 20 }}>
                    <p style={{ color: 'var(--text-secondary)' }}>Havuzda gönderici başlığı yok. Varsayılan 'SMS Panel' kullanılır.</p>
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                    {senderIds.map((s) => (
                      <span key={s} className="recipient-tag">
                        {s}
                        <button type="button" onClick={() => handleRemoveSenderId(s)}>×</button>
                      </span>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      )}

      {tab === 'simbank' && (
        <div className="card" style={{ maxWidth: 700 }}>
          <div className="card-header">
            <h3 className="card-title">SIM Bank</h3>
          </div>
          <p className="form-hint" style={{ marginBottom: 16 }}>
            Çoklu SIM kartı havuzu. Round-robin rotasyonda en az kullanılan SIM otomatik seçilir. Gönderici başlığı olarak SIM'in telefon numarası kullanılır.
          </p>
          {simLoading ? (
            <div style={{ textAlign: 'center', padding: 40 }}><div className="spinner"></div></div>
          ) : (
            <>
              <div className="form-group">
                <label className="form-label">SIM Rotasyonu</label>
                <select
                  className="form-select"
                  value={simRotation}
                  onChange={(e) => handleSimRotationChange(e.target.value)}
                >
                  <option value="none">Kapalı (SIM bank kullanılmaz)</option>
                  <option value="round-robin">Round-Robin (en az kullanılan SIM'i seç)</option>
                </select>
              </div>

              <div className="form-group">
                <label className="form-label">Yeni SIM Kartı Ekle</label>
                <form onSubmit={handleAddSim} style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 12 }}>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <input
                      className="form-input"
                      value={simForm.phone}
                      onChange={(e) => setSimForm({ ...simForm, phone: e.target.value })}
                      placeholder="SIM telefon numarası"
                      style={{ flex: 1 }}
                      required
                    />
                    <select
                      className="form-select"
                      value={simForm.provider}
                      onChange={(e) => setSimForm({ ...simForm, provider: e.target.value })}
                      style={{ width: 160 }}
                    >
                      <option value="twilio">Twilio</option>
                      <option value="vonage">Vonage (Nexmo)</option>
                      <option value="plivo">Plivo</option>
                      <option value="msg91">MSG91</option>
                      <option value="infobip">Infobip</option>
                      <option value="httpapi">HTTP API (Özel)</option>
                      <option value="mock">Mock (Test)</option>
                    </select>
                  </div>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <input
                      className="form-input"
                      value={simForm.operator}
                      onChange={(e) => setSimForm({ ...simForm, operator: e.target.value })}
                      placeholder="Operatör (ör: Turkcell)"
                      style={{ flex: 1 }}
                    />
                    <input
                      className="form-input"
                      value={simForm.label}
                      onChange={(e) => setSimForm({ ...simForm, label: e.target.value })}
                      placeholder="Etiket (opsiyonel)"
                      style={{ flex: 1 }}
                    />
                  </div>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <input
                      className="form-input"
                      value={simForm.api_key}
                      onChange={(e) => setSimForm({ ...simForm, api_key: e.target.value })}
                      placeholder={simForm.provider === 'httpapi' ? 'API Key (opsiyonel)' : 'API Key / Account SID'}
                      style={{ flex: 1 }}
                    />
                    <input
                      className="form-input"
                      value={simForm.api_secret}
                      onChange={(e) => setSimForm({ ...simForm, api_secret: e.target.value })}
                      placeholder="API Secret / Auth Token"
                      style={{ flex: 1 }}
                    />
                  </div>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <input
                      className="form-input"
                      value={simForm.from_number}
                      onChange={(e) => setSimForm({ ...simForm, from_number: e.target.value })}
                      placeholder="Gönderici numarası (From)"
                      style={{ flex: 1 }}
                    />
                    {simForm.provider === 'httpapi' && (
                      <input
                        className="form-input"
                        value={simForm.api_url}
                        onChange={(e) => setSimForm({ ...simForm, api_url: e.target.value })}
                        placeholder="API URL (ör: https://api.example.com/sms?phone={phone}&message={message})"
                        style={{ flex: 2 }}
                      />
                    )}
                  </div>
                  <button type="submit" className="btn btn-primary" style={{ alignSelf: 'flex-start' }}>Ekle</button>
                </form>
              </div>

              <div className="form-group">
                <label className="form-label">SIM Kartları ({simCards.length})</label>
                {simCards.length === 0 ? (
                  <div className="empty-state" style={{ padding: 20 }}>
                    <p style={{ color: 'var(--text-secondary)' }}>Henüz SIM kartı eklenmemiş.</p>
                  </div>
                ) : (
                  <div className="table-wrapper">
                    <table className="table">
                      <thead>
                        <tr>
                          <th>Telefon</th>
                          <th>Sağlayıcı</th>
                          <th>Operatör</th>
                          <th>Etiket</th>
                          <th>Gönderim</th>
                          <th>Son Kullanım</th>
                          <th>Durum</th>
                          <th>İşlem</th>
                        </tr>
                      </thead>
                      <tbody>
                        {simCards.map((sim) => (
                          <tr key={sim.id}>
                            <td style={{ fontFamily: 'monospace', fontWeight: 600 }}>{sim.phone}</td>
                            <td><span className="badge badge-accent">{(sim.provider || 'twilio').toUpperCase()}</span></td>
                            <td>{sim.operator || '-'}</td>
                            <td>{sim.label || '-'}</td>
                            <td>{sim.sms_sent}</td>
                            <td style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                              {sim.last_used_at ? new Date(sim.last_used_at).toLocaleString('tr-TR') : '-'}
                            </td>
                            <td>
                              <span className={`badge ${sim.is_active ? 'badge-success' : 'badge-danger'}`}>
                                {sim.is_active ? 'Aktif' : 'Pasif'}
                              </span>
                            </td>
                            <td>
                              <div style={{ display: 'flex', gap: 6 }}>
                                <button className="btn btn-sm btn-secondary" onClick={() => handleToggleSim(sim)}>
                                  {sim.is_active ? 'Pasif' : 'Aktif'}
                                </button>
                                <button className="btn btn-sm btn-danger" onClick={() => handleRemoveSim(sim.id)}>Sil</button>
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      )}

      {tab === 'keys' && (
        <div className="card">
          <div className="card-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <h3 className="card-title">API Anahtarları</h3>
            <button className="btn btn-primary btn-sm" onClick={() => setShowCreateKey(true)}>
              <Icon name="plus" size={15} /> Yeni Anahtar
            </button>
          </div>
          <p className="form-hint" style={{ marginBottom: 12 }}>
            Dış sistemler (ör. bahis sitesi) panel hesabıyla değil bu anahtarla API'ye bağlanır. Tam anahtar yalnızca oluşturma anında gösterilir.
          </p>
          {keyLoading ? (
            <div style={{ textAlign: 'center', padding: 40 }}><div className="spinner"></div></div>
          ) : keys.length === 0 ? (
            <div className="empty-state">Henüz API anahtarı oluşturulmadı.</div>
          ) : (
            <div className="table-wrapper">
              <table className="table">
                <thead>
                  <tr>
                    <th>Ad</th>
                    <th>Önek · Son 4</th>
                    <th>Yetkiler</th>
                    <th>Günlük Kota</th>
                    <th>Güvenlik</th>
                    <th>Son Kullanım</th>
                    <th>Durum</th>
                    <th>İşlemler</th>
                  </tr>
                </thead>
                <tbody>
                  {keys.map((k) => (
                    <tr key={k.id}>
                      <td style={{ fontWeight: 600 }}>{k.name}</td>
                      <td style={{ fontFamily: 'monospace', fontSize: 12 }}>
                        {k.prefix}···{k.key_tail}
                      </td>
                      <td>
                        {k.scopes.split(',').map((s) => (
                          <span key={s} className="badge badge-warning" style={{ marginRight: 4 }}>{s}</span>
                        ))}
                      </td>
                      <td>{k.daily_credit_cap > 0 ? `${k.daily_credit_cap} kredi` : 'Sınırsız'}</td>
                      <td>
                        <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                          {k.has_hmac && <span className="badge badge-accent">HMAC</span>}
                          {k.allowed_ips && <span className="badge badge-accent">IP: {k.allowed_ips}</span>}
                          {k.expires_at && (
                            <span className={`badge ${new Date(k.expires_at) > new Date() ? 'badge-warning' : 'badge-danger'}`}>
                              {new Date(k.expires_at).toLocaleDateString('tr-TR')}
                            </span>
                          )}
                          {!k.has_hmac && !k.allowed_ips && !k.expires_at && <span className="form-hint">—</span>}
                        </div>
                      </td>
                      <td style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{k.last_used_at ? new Date(k.last_used_at).toLocaleString('tr-TR') : '-'}</td>
                      <td>
                        <span className={`badge ${k.is_active ? 'badge-success' : 'badge-danger'}`}>
                          {k.is_active ? 'Aktif' : 'İptal'}
                        </span>
                      </td>
                      <td>
                        {k.is_active && (
                          <div style={{ display: 'flex', gap: 6 }}>
                            <button className="btn btn-sm btn-secondary" onClick={() => handleRotateKey(k)}>Döndür</button>
                            <button className="btn btn-sm btn-danger" onClick={() => handleRevokeKey(k)}>İptal Et</button>
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {tab === 'endpoints' && (
        <div className="card">
          <div className="card-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <h3 className="card-title">Event Webhook Uçları</h3>
            <button className="btn btn-primary btn-sm" onClick={() => setShowCreateEp(true)}>
              <Icon name="plus" size={15} /> Yeni Uç
            </button>
          </div>
          <p className="form-hint" style={{ marginBottom: 12 }}>
            Dış sisteminize (ör. bahis sitesi) imzalı etkinlik bildirimi gönderilir: OTP doğrulandı (otp.verified) ve teslim durumu güncellendi (delivery.updated). Secret yalnız oluşturma anında gösterilir.
          </p>
          {epLoading ? (
            <div style={{ textAlign: 'center', padding: 40 }}><div className="spinner"></div></div>
          ) : endpoints.length === 0 ? (
            <div className="empty-state">Henüz webhook ucu tanımlanmadı.</div>
          ) : (
            <div className="table-wrapper">
              <table className="table">
                <thead>
                  <tr>
                    <th>Ad</th>
                    <th>URL</th>
                    <th>Eventlar</th>
                    <th>Son Başarı</th>
                    <th>Son Hata</th>
                    <th>Durum</th>
                    <th>İşlemler</th>
                  </tr>
                </thead>
                <tbody>
                  {endpoints.map((ep) => (
                    <tr key={ep.id}>
                      <td style={{ fontWeight: 600 }}>{ep.name}</td>
                      <td style={{ fontFamily: 'monospace', fontSize: 12, maxWidth: 260, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{ep.url}</td>
                      <td>
                        {ep.events.split(',').map((ev) => (
                          <span key={ev} className="badge badge-accent" style={{ marginRight: 4 }}>{ev}</span>
                        ))}
                      </td>
                      <td style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                        {ep.last_success_at ? new Date(ep.last_success_at).toLocaleString('tr-TR') : '-'}
                      </td>
                      <td style={{ fontSize: 12, color: ep.last_error ? 'var(--red)' : 'var(--text-muted)', maxWidth: 180, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {ep.last_error || '-'}
                      </td>
                      <td>
                        <span className={`badge ${ep.is_active ? 'badge-success' : 'badge-danger'}`}>
                          {ep.is_active ? 'Aktif' : 'Pasif'}
                        </span>
                      </td>
                      <td>
                        <div style={{ display: 'flex', gap: 6 }}>
                          <button className="btn btn-sm btn-secondary" onClick={() => handleToggleEp(ep)}>
                            {ep.is_active ? 'Pasif' : 'Aktif'}
                          </button>
                          <button className="btn btn-sm btn-danger" onClick={() => handleDeleteEp(ep)}>Sil</button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {tab === 'balance' && balanceData && (
        <div>
          <div style={{ display: 'flex', gap: 16, marginBottom: 20, flexWrap: 'wrap' }}>
            <div className="card stat-card" style={{ flex: 1, minWidth: 160 }}>
              <div className="stat-label">Mevcut Bakiye</div>
              <div className="stat-value">{balanceData.balance} SMS</div>
            </div>
            <div className="card stat-card" style={{ flex: 1, minWidth: 160 }}>
              <div className="stat-label">Bugün Gönderilen</div>
              <div className="stat-value">{balanceData.todaySent} SMS</div>
            </div>
          </div>
          <div className="card">
            <div className="card-header">
              <h3 className="card-title">Bakiye Hareketleri (son 50)</h3>
            </div>
            {balanceData.transactions.length === 0 ? (
              <div className="empty-state">Henüz bakiye hareketi yok.</div>
            ) : (
              <div className="table-wrapper">
                <table className="table">
                  <thead>
                    <tr>
                      <th>Tarih</th>
                      <th>Miktar</th>
                      <th>Tip</th>
                      <th>Açıklama</th>
                    </tr>
                  </thead>
                  <tbody>
                    {balanceData.transactions.map((t) => (
                      <tr key={t.id}>
                        <td style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                          {new Date(t.created_at).toLocaleString('tr-TR')}
                        </td>
                        <td style={{ fontWeight: 700 }}>
                          <span className={t.amount > 0 ? 'text-success' : 'text-danger'}>
                            {t.amount > 0 ? '+' : ''}{t.amount}
                          </span>
                        </td>
                        <td>
                          <span className={`badge ${t.type === 'add' ? 'badge-success' : 'badge-accent'}`}>
                            {t.type === 'add' ? 'Yükleme' : 'Harcama'}
                          </span>
                        </td>
                        <td style={{ fontSize: 13 }}>{t.description || '-'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {showCreateKey && (
        <div className="modal-overlay" onClick={() => setShowCreateKey(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3 className="modal-title">Yeni API Anahtarı</h3>
            <form onSubmit={handleCreateKey}>
              <div className="form-group">
                <label className="form-label">Anahtar Adı *</label>
                <input
                  className="form-input"
                  value={keyForm.name}
                  onChange={(e) => setKeyForm({ ...keyForm, name: e.target.value })}
                  required
                  maxLength={100}
                  placeholder="ör. Bahis sitesi ana sunucu"
                />
              </div>
              <div className="form-group">
                <label className="form-label">Yetkiler (scope)</label>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {SCOPE_OPTIONS.map((s) => (
                    <label key={s.value} style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={keyForm.scopes.includes(s.value)}
                        onChange={() => toggleScope(s.value)}
                      />
                      <span>{s.label} <span className="form-hint" style={{ fontFamily: 'monospace' }}>({s.value})</span></span>
                    </label>
                  ))}
                </div>
              </div>
              <div className="form-group">
                <label className="form-label">Günlük Kredi Kotası (0 = sınırsız)</label>
                <input
                  className="form-input"
                  type="number"
                  min="0"
                  value={keyForm.dailyCreditCap}
                  onChange={(e) => setKeyForm({ ...keyForm, dailyCreditCap: e.target.value })}
                  placeholder="0"
                />
              </div>
              <div className="form-group">
                <label className="form-label">Süre (saniye, boş = sınırsız)</label>
                <input
                  className="form-input"
                  type="number"
                  min="1"
                  value={keyForm.expiresInSeconds}
                  onChange={(e) => setKeyForm({ ...keyForm, expiresInSeconds: e.target.value })}
                  placeholder="boş = hiç dolmaz"
                />
                <div className="form-hint">Örn. 86400 = 1 gün. Dolunca anahtar otomatik devre dışı kalır.</div>
              </div>
              <div className="form-group">
                <label className="form-label">IP Beyaz Listesi (virgülle, boş = her yer)</label>
                <input
                  className="form-input"
                  value={keyForm.allowedIps}
                  onChange={(e) => setKeyForm({ ...keyForm, allowedIps: e.target.value })}
                  placeholder="1.2.3.4, 5.6.7.8/24"
                />
                <div className="form-hint">Yalnızca bu IP/CIDR'lerden gelen istekler kabul edilir.</div>
              </div>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', marginBottom: 16 }}>
                <input
                  type="checkbox"
                  checked={keyForm.enableHmac}
                  onChange={(e) => setKeyForm({ ...keyForm, enableHmac: e.target.checked })}
                />
                HMAC imzası zorunlu olsun (X-Timestamp + X-Signature)
              </label>
              <div className="modal-actions">
                <button type="button" className="btn btn-secondary" onClick={() => setShowCreateKey(false)}>İptal</button>
                <button type="submit" className="btn btn-primary">Oluştur</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {newKey && (
        <div className="modal-overlay" onClick={() => setNewKey(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3 className="modal-title">Anahtar Oluşturuldu</h3>
            <div className="form-hint" style={{ marginBottom: 12 }}>
              {newKey.message}
            </div>
            <label className="form-label">Tam Anahtar</label>
            <input
              className="form-input"
              style={{ fontFamily: 'monospace' }}
              value={newKey.key}
              readOnly
              onFocus={(e) => e.target.select()}
            />
            {(newKey.hmacEnabled || newKey.hmacSecret) ? (
              <>
                <label className="form-label" style={{ marginTop: 12 }}>HMAC Gizli Anahtarı</label>
                <input
                  className="form-input"
                  style={{ fontFamily: 'monospace' }}
                  value={newKey.hmacSecret}
                  readOnly
                  onFocus={(e) => e.target.select()}
                />
                <div className="form-hint">
                  {"İstek imzalamak için imza: HMAC-SHA256(secret, timestamp+method+path+rawBody birleşimi) hex. Gerekli başlıklar: X-Timestamp (Unix sn) ve X-Signature."}
                </div>
              </>
            ) : null}
            <div className="modal-actions">
              <button type="button" className="btn btn-secondary" onClick={() => setNewKey(null)}>Kapat</button>
            </div>
          </div>
        </div>
      )}

      {showCreateEp && (
        <div className="modal-overlay" onClick={() => setShowCreateEp(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3 className="modal-title">Yeni Event Webhook Ucu</h3>
            <form onSubmit={handleCreateEp}>
              <div className="form-group">
                <label className="form-label">Uç Adı *</label>
                <input
                  className="form-input"
                  value={epForm.name}
                  onChange={(e) => setEpForm({ ...epForm, name: e.target.value })}
                  required
                  maxLength={100}
                  placeholder="ör. bahis sitesi bildirim sunucusu"
                />
              </div>
              <div className="form-group">
                <label className="form-label">Hedef URL *</label>
                <input
                  className="form-input"
                  type="url"
                  value={epForm.url}
                  onChange={(e) => setEpForm({ ...epForm, url: e.target.value })}
                  required
                  placeholder="https://bahis-site.com/api/sms-events"
                />
              </div>
              <div className="form-group">
                <label className="form-label">Eventlar (virgülle)</label>
                <input
                  className="form-input"
                  value={epForm.events}
                  onChange={(e) => setEpForm({ ...epForm, events: e.target.value })}
                  placeholder="otp.verified,delivery.updated"
                />
                <div className="form-hint">İzinli: otp.verified, delivery.updated</div>
              </div>
              <div className="modal-actions">
                <button type="button" className="btn btn-secondary" onClick={() => setShowCreateEp(false)}>İptal</button>
                <button type="submit" className="btn btn-primary">Oluştur</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {newEp && (
        <div className="modal-overlay" onClick={() => setNewEp(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3 className="modal-title">Uç Noktası Oluşturuldu</h3>
            <div className="form-hint" style={{ marginBottom: 12 }}>
              {newEp.message}
            </div>
            <label className="form-label">Secret</label>
            <input
              className="form-input"
              style={{ fontFamily: 'monospace' }}
              value={newEp.secret}
              readOnly
              onFocus={(e) => e.target.select()}
            />
            <div className="form-hint">
              {"İmza doğrulama: X-SMS-Signature = HMAC-SHA256(secret, 'event\\nbayraklanma\\nbody') hex. Başlıklar: X-SMS-Event, X-SMS-Timestamp ve X-SMS-Signature."}
            </div>
            <div className="modal-actions">
              <button type="button" className="btn btn-secondary" onClick={() => setNewEp(null)}>Kapat</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default Settings;