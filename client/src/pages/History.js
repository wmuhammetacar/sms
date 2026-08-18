import React, { useState, useEffect } from 'react';
import toast from 'react-hot-toast';
import API from '../utils/api';
import { useAuth } from '../context/AuthContext';
import Icon from '../components/Icon';

function History() {
  const { user } = useAuth();
  const [logs, setLogs] = useState([]);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [filter, setFilter] = useState('all');
  const [reloadKey, setReloadKey] = useState(0);
  const limit = 20;

  useEffect(() => {
    setLoading(true);
    setError(false);
    const params = { page, limit, status: filter };
    API.get('/sms/history', { params })
      .then((res) => {
        setLogs(res.data.logs);
        setTotal(res.data.total);
      })
      .catch(() => setError(true))
      .finally(() => setLoading(false));
  }, [page, filter, user?.role, reloadKey]);

  const totalPages = Math.ceil(total / limit);

  const handleExport = async () => {
    try {
      const res = await API.get('/sms/history/export', { responseType: 'blob' });
      const url = window.URL.createObjectURL(new Blob([res.data]));
      const a = document.createElement('a');
      a.href = url;
      a.download = 'sms-gecmis.csv';
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.URL.revokeObjectURL(url);
    } catch {
      toast.error('Dışa aktarma başarısız');
    }
  };

  return (
    <div>
      <div className="page-header">
        <div>
          <h2 className="page-title">SMS Geçmişi</h2>
        </div>
        <div className="header-actions">
          <select className="form-select" style={{ width: 'auto' }} value={filter} onChange={(e) => { setFilter(e.target.value); setPage(1); }}>
            <option value="all">Tümü</option>
            <option value="sent">Başarılı</option>
            <option value="failed">Başarısız</option>
          </select>
          <button className="btn btn-secondary btn-sm" onClick={handleExport}>
            <Icon name="download" size={14} /> CSV İndir
          </button>
        </div>
      </div>

      <div className="card">
        {loading ? (
          <div style={{ textAlign: 'center', padding: 40 }}><div className="spinner"></div></div>
        ) : error ? (
          <div className="empty-state">
            <div className="empty-state-icon"><Icon name="alert" /></div>
            <p>Geçmiş yüklenemedi</p>
            <button className="btn btn-secondary" onClick={() => setReloadKey((k) => k + 1)} style={{ marginTop: 12 }}>Yeniden Dene</button>
          </div>
        ) : logs.length === 0 ? (
          <div className="empty-state">
            <div className="empty-state-icon"><Icon name="history" /></div>
            <p>Henüz SMS kaydı bulunmuyor</p>
          </div>
        ) : (
          <>
            <div className="table-wrapper">
              <table className="table">
                <thead>
                  <tr>
                    {user?.role === 'admin' && <th>Kullanıcı</th>}
                    <th>Alıcı</th>
                    <th>Mesaj</th>
                    <th>Gönderici</th>
                    <th>Sağlayıcı</th>
                    <th>Durum</th>
                    <th>Tarih</th>
                  </tr>
                </thead>
                <tbody>
                  {logs.map((log) => (
                    <tr key={log.id}>
                      {user?.role === 'admin' && <td>{log.username || log.fullname || '-'}</td>}
                      <td>{log.recipient}</td>
                      <td style={{ maxWidth: 200, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {log.message}
                      </td>
                      <td>{log.sender_id || '-'}</td>
                      <td style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{log.provider || '-'}</td>
                      <td>
                        <span className={`badge ${log.status === 'sent' ? 'badge-success' : log.status === 'failed' ? 'badge-danger' : 'badge-warning'}`}>
                          {log.status === 'sent' ? 'Başarılı' : log.status === 'failed' ? 'Başarısız' : 'Bekliyor'}
                        </span>
                      </td>
                      <td style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                        {new Date(log.created_at).toLocaleString('tr-TR')}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {totalPages > 1 && (
              <div className="pagination">
                <button disabled={page <= 1} onClick={() => setPage(page - 1)}>← Önceki</button>
                <span>Sayfa {page} / {totalPages}</span>
                <button disabled={page >= totalPages} onClick={() => setPage(page + 1)}>Sonraki →</button>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

export default History;