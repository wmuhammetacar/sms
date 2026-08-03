import React, { useState, useEffect } from 'react';
import API from '../utils/api';
import { useAuth } from '../context/AuthContext';

function History() {
  const { user } = useAuth();
  const [logs, setLogs] = useState([]);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState('all');
  const limit = 20;

  useEffect(() => {
    setLoading(true);
    const params = { page, limit };
    if (user?.role === 'admin') {
      params.status = filter;
    }
    API.get('/sms/history', { params })
      .then((res) => {
        setLogs(res.data.logs);
        setTotal(res.data.total);
      })
      .catch(() => {})
      .finally(() => setLoading(false));
  }, [page, filter, user?.role]);

  const totalPages = Math.ceil(total / limit);

  return (
    <div>
      <div className="card-header" style={{padding: 0, marginBottom: 20}}>
        <h2 style={{ fontSize: '22px', fontWeight: 700 }}>SMS Geçmişi</h2>
        <div style={{ display: 'flex', gap: 8 }}>
          <select className="form-select" style={{ width: 'auto' }} value={filter} onChange={(e) => { setFilter(e.target.value); setPage(1); }}>
            <option value="all">Tümü</option>
            <option value="sent">Başarılı</option>
            <option value="failed">Başarısız</option>
          </select>
        </div>
      </div>

      <div className="card">
        {loading ? (
          <div style={{ textAlign: 'center', padding: 40 }}><div className="spinner"></div></div>
        ) : logs.length === 0 ? (
          <div className="empty-state">
            <div className="empty-state-icon">📋</div>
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