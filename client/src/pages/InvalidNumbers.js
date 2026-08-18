import React, { useState, useEffect } from 'react';
import API from '../utils/api';
import toast from 'react-hot-toast';
import Pagination from '../components/Pagination';

const REASON_LABELS = {
  otomatik_tespit: 'Otomatik (gönderim hatası)',
  toplu_dogrulama: 'Toplu doğrulama',
  toplu_ekleme: 'Toplu ekleme',
  manuel: 'Manuel',
};

function InvalidNumbers() {
  const [list, setList] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [search, setSearch] = useState('');
  const [phone, setPhone] = useState('');
  const [bulkText, setBulkText] = useState('');
  const [showBulk, setShowBulk] = useState(false);
  const [validating, setValidating] = useState(false);
  const limit = 50;

  useEffect(() => { load(); /* eslint-disable-line react-hooks/exhaustive-deps */ }, [page, search]);

  const load = () => {
    setLoading(true);
    setError(null);
    API.get('/sms/invalid-numbers', { params: { page, limit, search } })
      .then((res) => {
        setList(res.data.invalidNumbers || []);
        setTotal(res.data.total || 0);
      })
      .catch(() => setError('Geçersiz numaralar yüklenemedi'))
      .finally(() => setLoading(false));
  };

  const handleAdd = async (e) => {
    e.preventDefault();
    if (!phone) return toast.error('Telefon numarası zorunludur');
    try {
      await API.post('/sms/invalid-numbers', { phone });
      toast.success('Numara eklendi');
      setPhone('');
      load();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Hata oluştu');
    }
  };

  const handleDelete = async (id) => {
    if (!window.confirm('Bu numarayı geçersiz listesinden çıkarmak istediğinize emin misiniz?')) return;
    try {
      await API.delete(`/sms/invalid-numbers/${id}`);
      toast.success('Listeden çıkarıldı');
      load();
    } catch {
      toast.error('İşlem başarısız');
    }
  };

  // Yapıştırılan metni satırlara böler; sayılar manuel eklenir (rehberden kopyalama için)
  const handleBulk = async () => {
    const phones = bulkText.split(/\n|,|;|\t/).map((p) => p.trim()).filter(Boolean);
    if (phones.length === 0) return toast.error('Yapıştırılacak numara yok');
    try {
      const res = await API.post('/sms/invalid-numbers/bulk', { numbers: phones });
      toast.success(`${res.data.inserted} numara eklendi`);
      setBulkText('');
      setShowBulk(false);
      load();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Toplu ekleme başarısız');
    }
  };

  const handleValidate = async () => {
    setValidating(true);
    try {
      const rows = await API.get('/sms/contacts/select');
      const numbers = rows.data.map((c) => c.phone).slice(0, 1000);
      if (numbers.length === 0) return toast.error('Rehberde numara yok');
      const res = await API.post('/sms/invalid-numbers/validate', { numbers });
      if (!res.data.supported) {
        toast('Toplu doğrulama bu sağlayıcıda desteklenmiyor', { icon: '⚠️' });
      } else if (res.data.invalid > 0) {
        toast.error(`${res.data.invalid} geçersiz numara tespit edildi ve listeye eklendi`);
      } else {
        toast.success(`Doğrulandı: ${res.data.checked} numara, geçersiz yok`);
      }
      load();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Doğrulama başarısız');
    } finally {
      setValidating(false);
    }
  };

  if (loading) return <div className="loading-screen"><div className="spinner"></div></div>;

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, flexWrap: 'wrap', marginBottom: 8 }}>
        <div>
          <h2 style={{ fontSize: '22px', fontWeight: 700 }}>
            Geçersiz/Eski Numaralar{' '}
            <span style={{ fontSize: 14, fontWeight: 400, color: 'var(--text-secondary)' }}>({list.length} / {total} gösteriliyor)</span>
          </h2>
          <p style={{ color: 'var(--text-secondary)', fontSize: 14, marginTop: 4 }}>
            Gönderimde sağlayıcının "geçersiz numara" döndürdüğü numaralar otomatik buraya eklenir
            (kişi numarasını değiştirdi / hat pasif oldu). Bu listeye gönderim yapılmaz.
          </p>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <input
            className="form-input"
            style={{ width: 200 }}
            value={search}
            onChange={(e) => { setSearch(e.target.value); setPage(1); }}
            placeholder="Numara ara..."
          />
          <button className="btn btn-secondary btn-sm" onClick={() => setShowBulk((v) => !v)}>
            📥 Toplu Ekle
          </button>
          <button className="btn btn-secondary btn-sm" onClick={handleValidate} disabled={validating}>
            {validating ? '⏳ Doğrulanıyor...' : '🔄 Rehberi Doğrula'}
          </button>
        </div>
      </div>

      <div className="card" style={{ marginBottom: 20 }}>
        <form onSubmit={handleAdd} style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <div className="form-group" style={{ flex: 1, minWidth: 180, marginBottom: 0 }}>
            <label className="form-label">Telefon Numarası</label>
            <input className="form-input" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="05XXXXXXXXX" />
          </div>
          <button type="submit" className="btn btn-primary">Ekle</button>
        </form>

        {showBulk && (
          <div style={{ borderTop: '1px solid var(--border)', marginTop: 12, paddingTop: 12 }}>
            <label className="form-label">Yapıştırın (her satırda/ağrıayırdığında bir numara)</label>
            <textarea
              className="form-textarea"
              value={bulkText}
              onChange={(e) => setBulkText(e.target.value)}
              placeholder={'05301234567\n05302345678;0543x'}
              rows={4}
            />
            <button className="btn btn-primary" onClick={handleBulk} style={{ marginTop: 8 }}>Toplu Ekle</button>
          </div>
        )}
      </div>

      <div className="card">
        {error ? (
          <div className="empty-state">
            <div className="empty-state-icon">⚠️</div>
            <p>{error}</p>
            <button className="btn btn-secondary" onClick={load} style={{ marginTop: 12 }}>Yeniden Dene</button>
          </div>
        ) : list.length === 0 ? (
          <div className="empty-state">
            <div className="empty-state-icon">✅</div>
            <p>Geçersiz numara listesi boş</p>
          </div>
        ) : (
          <>
            <div className="table-wrapper">
              <table className="table">
                <thead>
                  <tr>
                    <th>Telefon</th>
                    <th>Kaynak</th>
                    <th>Tarih</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {list.map((n) => (
                    <tr key={n.id}>
                      <td>{n.phone}</td>
                      <td>
                        <span className={`badge ${n.reason === 'otomatik_tespit' ? 'badge-warning' : 'badge-accent'}`}>
                          {REASON_LABELS[n.reason] || n.reason || '-'}
                        </span>
                        {n.provider && n.provider !== 'manual' && (
                          <span style={{ fontSize: 11, color: 'var(--text-secondary)', marginLeft: 6 }}>{n.provider}</span>
                        )}
                      </td>
                      <td style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                        {new Date(n.created_at).toLocaleString('tr-TR')}
                      </td>
                      <td>
                        <button className="btn btn-secondary btn-sm" onClick={() => handleDelete(n.id)}>Çıkar</button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pagination page={page} total={total} limit={limit} onChange={setPage} />
          </>
        )}
      </div>
    </div>
  );
}

export default InvalidNumbers;