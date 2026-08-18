import React, { useState, useEffect } from 'react';
import API from '../utils/api';
import toast from 'react-hot-toast';

const PROVIDER_LABELS = {
  netgsm: 'Netgsm',
  twilio: 'Twilio',
  textbelt: 'Textbelt',
  mock: 'Mock (test — gerçek SMS göndermez)',
};

function Settings() {
  const [loading, setLoading] = useState(true);
  const [smsPerCredit, setSmsPerCredit] = useState('1');
  const [provider, setProvider] = useState(null);

  useEffect(() => {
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
  }, []);

  const handleSave = async (e) => {
    e.preventDefault();
    try {
      await API.put('/sms/settings', { key: 'sms_per_credit', value: smsPerCredit });
      toast.success('Ayar güncellendi');
    } catch (err) {
      toast.error('Güncelleme başarısız');
    }
  };

  if (loading) return <div className="loading-screen"><div className="spinner"></div></div>;

  return (
    <div>
      <div className="page-header">
        <div>
          <h2 className="page-title">Sistem Ayarları</h2>
        </div>
      </div>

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
            <div className="form-hint">1 = her SMS 1 kredi, 0.5 = 2 SMS 1 kredi</div>
          </div>
          <button type="submit" className="btn btn-primary">Kaydet</button>
        </form>
      </div>
    </div>
  );
}

export default Settings;