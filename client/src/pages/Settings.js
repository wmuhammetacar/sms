import React, { useState, useEffect } from 'react';
import API from '../utils/api';
import toast from 'react-hot-toast';

function Settings() {
  const [settings, setSettings] = useState([]);
  const [loading, setLoading] = useState(true);
  const [smsPerCredit, setSmsPerCredit] = useState('1');

  useEffect(() => {
    API.get('/sms/settings')
      .then((res) => {
        setSettings(res.data);
        const sms = res.data.find((s) => s.key === 'sms_per_credit');
        if (sms) setSmsPerCredit(sms.value);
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
      <h2 style={{ fontSize: '22px', fontWeight: 700, marginBottom: '24px' }}>Sistem Ayarları</h2>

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