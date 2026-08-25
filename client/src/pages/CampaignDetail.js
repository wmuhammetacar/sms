import React, { useState, useEffect } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import API from '../utils/api';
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

const RECIPIENT_STATUS = {
  pending: 'Bekliyor',
  sent: 'Gönderildi',
  failed: 'Hata',
};

function CampaignDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [campaign, setCampaign] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [recipients, setRecipients] = useState([]);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const limit = 50;

  const load = (silent) => {
    if (!silent) setLoading(true);
    if (!silent) setError(null);
    API.get(`/sms/campaigns/${id}`)
      .then((res) => setCampaign(res.data))
      .catch(() => { if (!silent) setError('Kampanya yüklenemedi'); });
    API.get(`/sms/campaigns/${id}/recipients`, { params: { page, limit } })
      .then((res) => {
        setRecipients(res.data.recipients || []);
        setTotal(res.data.total || 0);
      })
      .catch(() => { if (!silent) setError('Alıcı listesi yüklenemedi'); })
      .finally(() => { if (!silent) setLoading(false); });
  };

  const handleAction = async (action) => {
    if (!window.confirm(`Kampanyayı ${action === 'cancel' ? 'iptal etmek' : action === 'pause' ? 'duraklatmak' : 'devam ettirmek'} istediğinize emin misiniz?`)) return;
    try {
      await API.post(`/sms/campaigns/${id}/${action}`);
      load(false);
    } catch (err) {
      alert(err.response?.data?.error || 'İşlem başarısız');
    }
  };

  const isActive = campaign && ['queued', 'processing', 'scheduled'].includes(campaign.status);

  useEffect(() => {
    load(false);
    if (!isActive) return undefined;
    const interval = setInterval(() => load(true), 5000);
    return () => clearInterval(interval);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, page, isActive]);

  if (loading) return <div className="loading-screen"><div className="spinner"></div></div>;

  if (error) {
    return (
      <div className="card" style={{ marginTop: 20 }}>
        <div className="empty-state">
          <div className="empty-state-icon"><Icon name="alert" /></div>
          <p>{error}</p>
          <button className="btn btn-secondary" onClick={() => load(false)} style={{ marginTop: 12 }}>Yeniden Dene</button>
        </div>
      </div>
    );
  }

  if (!campaign) return null;

  return (
    <div>
      <div className="page-header">
        <div>
          <h2 className="page-title">
            {campaign.title || '(başlıksız kampanya)'}
          </h2>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          {['queued', 'processing', 'scheduled'].includes(campaign.status) && (
            <button className="btn btn-secondary btn-sm" onClick={() => handleAction('pause')}>
              <Icon name="pause" size={14} /> Duraklat
            </button>
          )}
          {campaign.status === 'paused' && (
            <button className="btn btn-primary btn-sm" onClick={() => handleAction('resume')}>
              <Icon name="play" size={14} /> Devam Et
            </button>
          )}
          {['queued', 'processing', 'scheduled', 'paused'].includes(campaign.status) && (
            <button className="btn btn-danger btn-sm" onClick={() => handleAction('cancel')}>
              <Icon name="x-circle" size={14} /> İptal Et
            </button>
          )}
          <button className="btn btn-secondary btn-sm" onClick={() => navigate('/campaigns')}>
            <Icon name="chevron-left" size={14} /> Kampanyalar
          </button>
        </div>
      </div>

      <div className="card" style={{ marginBottom: 20 }}>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 16 }}>
          <div>
            <div className="stat-label">Durum</div>
            <span className={`badge ${campaign.status === 'completed' ? 'badge-success' : campaign.status === 'failed' ? 'badge-danger' : campaign.status === 'scheduled' ? 'badge-warning' : 'badge-accent'}`}>
              {STATUS_LABELS[campaign.status] || campaign.status}
            </span>
          </div>
          <div>
            <div className="stat-label">Alıcı</div>
            <div style={{ fontSize: 18, fontWeight: 700 }}>{campaign.total_count}</div>
          </div>
          <div>
            <div className="stat-label">Başarılı</div>
            <div className="text-success" style={{ fontSize: 18, fontWeight: 700 }}>{campaign.sent_count}</div>
          </div>
          <div>
            <div className="stat-label">Başarısız</div>
            <div className="text-danger" style={{ fontSize: 18, fontWeight: 700 }}>{campaign.failed_count}</div>
          </div>
          <div>
            <div className="stat-label">Kredi</div>
            <div style={{ fontSize: 18, fontWeight: 700 }}>{campaign.credits_used}</div>
          </div>
          {campaign.scheduled_at && (
            <div>
              <div className="stat-label">Zamanlanan</div>
              <div style={{ fontSize: 14, fontWeight: 700 }}>{new Date(campaign.scheduled_at).toLocaleString('tr-TR')}</div>
            </div>
          )}
        </div>
        <div style={{ marginTop: 16, paddingTop: 16, borderTop: '1px solid var(--border)' }}>
          <div className="stat-label" style={{ marginBottom: 6 }}>Mesaj</div>
          <div style={{ whiteSpace: 'pre-wrap', fontSize: 14, color: 'var(--text-secondary)' }}>
            {campaign.message || <em>(boş)</em>}
          </div>
        </div>
      </div>

      <div className="card">
        <div className="card-header">
          <h3 className="card-title">Alıcılar ({recipients.length} / {total})</h3>
        </div>
        {recipients.length === 0 ? (
          <div className="empty-state">
            <div className="empty-state-icon"><Icon name="contacts" /></div>
            <p>Bu kampanyada alıcı bulunmuyor</p>
          </div>
        ) : (
          <>
            <div className="table-wrapper">
              <table className="table">
                <thead>
                  <tr>
                    <th>Ad Soyad</th>
                    <th>Telefon</th>
                    <th>Durum</th>
                  </tr>
                </thead>
                <tbody>
                  {recipients.map((r) => (
                    <tr key={r.id}>
                      <td>{r.fullname || <span style={{ color: 'var(--text-secondary)' }}>-</span>}</td>
                      <td>{r.phone}</td>
                      <td>
                        <span className={`badge ${r.status === 'sent' ? 'badge-success' : r.status === 'failed' ? 'badge-danger' : 'badge-accent'}`}>
                          {RECIPIENT_STATUS[r.status] || r.status}
                        </span>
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

export default CampaignDetail;
