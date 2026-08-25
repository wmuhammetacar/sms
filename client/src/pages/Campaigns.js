import React, { useState, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import API from '../utils/api';
import { useAuth } from '../context/AuthContext';
import Pagination from '../components/Pagination';
import Icon from '../components/Icon';

const STATUS_LABELS = {
  queued: 'Sırada',
  processing: 'Gönderiliyor',
  completed: 'Tamamlandı',
  scheduled: 'Zamanlandı',
  failed: 'Hata',
  cancelled: 'İptal Edildi',
  paused: 'Duraklatıldı',
};

const ACTIVE_STATUSES = ['queued', 'processing', 'scheduled'];

function Campaigns() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [campaigns, setCampaigns] = useState([]);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const limit = 20;
  const hasActiveRef = useRef(false);

  const load = (silent) => {
    if (!silent) setLoading(true);
    if (!silent) setError(null);
    API.get('/sms/campaigns', { params: { page, limit } })
      .then((res) => {
        const list = res.data.campaigns || [];
        setCampaigns(list);
        setTotal(res.data.total || 0);
        hasActiveRef.current = list.some((c) => ACTIVE_STATUSES.includes(c.status));
      })
      .catch(() => { if (!silent) setError('Kampanyalar yüklenemedi'); })
      .finally(() => { if (!silent) setLoading(false); });
  };

  useEffect(() => {
    load(false);
    // Aktif kampanya varken 5 saniyede bir sessiz tazele (sayaçlar canlı güncellenir)
    const interval = setInterval(() => { if (hasActiveRef.current) load(true); }, 5000);
    return () => clearInterval(interval);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page]);

  return (
    <div>
      <div className="page-header">
        <div>
          <h2 className="page-title">Kampanyalar</h2>
        </div>
      </div>
      <div className="card">
        {loading ? (
          <div style={{ textAlign: 'center', padding: 40 }}><div className="spinner"></div></div>
        ) : error ? (
          <div className="empty-state">
            <div className="empty-state-icon"><Icon name="alert" /></div>
            <p>{error}</p>
            <button className="btn btn-secondary" onClick={() => load(false)} style={{ marginTop: 12 }}>Yeniden Dene</button>
          </div>
        ) : campaigns.length === 0 ? (
          <div className="empty-state">
            <div className="empty-state-icon"><Icon name="campaigns" /></div>
            <p>Henüz kampanya bulunmuyor</p>
          </div>
        ) : (
          <>
            <div className="table-wrapper">
              <table className="table">
                <thead>
                  <tr>
                    {user?.role === 'admin' && <th>Kullanıcı</th>}
                    <th>Başlık</th>
                    <th>Durum</th>
                    <th>Alıcı</th>
                    <th>Başarılı</th>
                    <th>Başarısız</th>
                    <th>İlerleme</th>
                    <th>Kredi</th>
                    <th>Tarih</th>
                  </tr>
                </thead>
                <tbody>
                  {campaigns.map((c) => {
                    const processed = (c.sent_count || 0) + (c.failed_count || 0);
                    const progress = c.total_count > 0 ? Math.round((processed / c.total_count) * 100) : 100;
                    return (
                      <tr key={c.id} onClick={() => navigate(`/campaigns/${c.id}`)} style={{ cursor: 'pointer' }}>
                        {user?.role === 'admin' && <td>{c.username || '-'}</td>}
                        <td>{c.title || <span style={{ color: 'var(--text-secondary)' }}>(başlıksız)</span>}</td>
                        <td>
                          <span className={`badge ${c.status === 'completed' ? 'badge-success' : c.status === 'failed' ? 'badge-danger' : c.status === 'scheduled' ? 'badge-warning' : 'badge-accent'}`}>
                            {STATUS_LABELS[c.status] || c.status}
                          </span>
                        </td>
                        <td>{c.total_count}</td>
                        <td className="text-success">{c.sent_count}</td>
                        <td className="text-danger">{c.failed_count}</td>
                        <td style={{ minWidth: 120 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                            <div className="progress-track" style={{ flex: 1 }}>
                              <div className="progress-fill" style={{ width: `${progress}%`, background: 'var(--green)' }} />
                            </div>
                            <span style={{ fontSize: 12, color: 'var(--text-secondary)', whiteSpace: 'nowrap' }}>{progress}%</span>
                          </div>
                        </td>
                        <td>{c.credits_used}</td>
                        <td style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                          {c.scheduled_at ? `⏰ ${new Date(c.scheduled_at).toLocaleString('tr-TR')}` : new Date(c.created_at).toLocaleString('tr-TR')}
                        </td>
                      </tr>
                    );
                  })}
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

export default Campaigns;
