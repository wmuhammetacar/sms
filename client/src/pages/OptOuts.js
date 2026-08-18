import React, { useState, useEffect } from 'react';
import API from '../utils/api';
import toast from 'react-hot-toast';
import Pagination from '../components/Pagination';

function OptOuts() {
  const [list, setList] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [search, setSearch] = useState('');
  const limit = 50;
  const [phone, setPhone] = useState('');
  const [reason, setReason] = useState('');

  useEffect(() => { load(); /* eslint-disable-line react-hooks/exhaustive-deps */ }, [page, search]);

  const load = () => {
    setLoading(true);
    setError(null);
    API.get('/sms/opt-outs', { params: { page, limit, search } })
      .then((res) => {
        setList(res.data.optOuts || []);
        setTotal(res.data.total || 0);
      })
      .catch(() => setError('Opt-out listesi yüklenemedi'))
      .finally(() => setLoading(false));
  };

  const handleAdd = async (e) => {
    e.preventDefault();
    if (!phone) return toast.error('Telefon numarası zorunludur');
    try {
      await API.post('/sms/opt-outs', { phone, reason });
      toast.success('Numara opt-out listesine eklendi');
      setPhone('');
      setReason('');
      load();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Hata oluştu');
    }
  };

  const handleDelete = async (id) => {
    if (!window.confirm('Bu numarayı listeden çıkarmak istediğinize emin misiniz?')) return;
    try {
      await API.delete(`/sms/opt-outs/${id}`);
      toast.success('Listeden çıkarıldı');
      load();
    } catch {
      toast.error('İşlem başarısız');
    }
  };

  if (loading) return <div className="loading-screen"><div className="spinner"></div></div>;

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, flexWrap: 'wrap', marginBottom: 8 }}>
        <div>
          <h2 style={{ fontSize: '22px', fontWeight: 700 }}>Opt-Out Listesi (KVKK) <span style={{ fontSize: 14, fontWeight: 400, color: 'var(--text-secondary)' }}>({list.length} / {total} gösteriliyor)</span></h2>
          <p style={{ color: 'var(--text-secondary)', fontSize: 14, marginTop: 4 }}>
            Buradaki numaralara SMS gönderilmez. Gönderim yaptığınızda bu numaralar otomatik olarak filtrelenir.
            KVKK/İYS uyumu için SMS almak istemeyen kişileri buraya ekleyin.
          </p>
        </div>
        <input
          className="form-input"
          style={{ width: 200 }}
          value={search}
          onChange={(e) => { setSearch(e.target.value); setPage(1); }}
          placeholder="Numara ara..."
        />
      </div>

      <div className="card" style={{ marginBottom: 20 }}>
        <form onSubmit={handleAdd} style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <div className="form-group" style={{ flex: 1, minWidth: 180, marginBottom: 0 }}>
            <label className="form-label">Telefon Numarası</label>
            <input className="form-input" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="05XXXXXXXXX" />
          </div>
          <div className="form-group" style={{ flex: 1, minWidth: 180, marginBottom: 0 }}>
            <label className="form-label">Sebep (opsiyonel)</label>
            <input className="form-input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="örn: Kullanıcı talebi" />
          </div>
          <button type="submit" className="btn btn-primary">Ekle</button>
        </form>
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
            <div className="empty-state-icon">🚫</div>
            <p>Opt-out listesi boş</p>
          </div>
        ) : (
          <div className="table-wrapper">
            <table className="table">
              <thead>
                <tr>
                  <th>Telefon</th>
                  <th>Sebep</th>
                  <th>Tarih</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {list.map((o) => (
                  <tr key={o.id}>
                    <td>{o.phone}</td>
                    <td style={{ color: 'var(--text-secondary)' }}>{o.reason || '-'}</td>
                    <td style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                      {new Date(o.created_at).toLocaleString('tr-TR')}
                    </td>
                    <td>
                      <button className="btn btn-danger btn-sm" onClick={() => handleDelete(o.id)}>Çıkar</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <Pagination page={page} total={total} limit={limit} onChange={setPage} />
    </div>
  );
}

export default OptOuts;
