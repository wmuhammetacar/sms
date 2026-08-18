import React, { useState } from 'react';
import { useAuth } from '../context/AuthContext';
import API from '../utils/api';
import toast from 'react-hot-toast';

function Profile() {
  const { user, setUser } = useAuth();
  const [oldPassword, setOldPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [loading, setLoading] = useState(false);

  const handleChangePassword = async (e) => {
    e.preventDefault();
    if (!oldPassword || !newPassword) return toast('Tüm alanları doldurun');
    setLoading(true);
    try {
      await API.post('/auth/change-password', { oldPassword, newPassword });
      const updated = { ...user, mustChangePassword: false };
      setUser(updated);
      localStorage.setItem('user', JSON.stringify(updated));
      toast.success('Şifre başarıyla güncellendi');
      setOldPassword('');
      setNewPassword('');
    } catch (err) {
      toast.error(err.response?.data?.error || 'Hata oluştu');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div>
      <h2 style={{ fontSize: '22px', fontWeight: 700, marginBottom: '24px' }}>Profil</h2>

      {user?.mustChangePassword && (
        <div className="form-hint" style={{ background: 'rgba(239,68,68,0.12)', border: '1px solid rgba(239,68,68,0.35)', color: '#f87171', padding: '12px 16px', borderRadius: 10, marginBottom: 20 }}>
          Güvenliğiniz için varsayılan şifrenizi değiştirmeniz gerekiyor. Lütfen aşağıdan yeni bir şifre belirleyin.
        </div>
      )}

      <div className="card profile-card">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12, marginBottom: 24 }}>
          <div>
            <span style={{ color: 'var(--text-secondary)', fontSize: 13 }}>Kullanıcı Adı</span>
            <p style={{ fontSize: 16, fontWeight: 600 }}>{user?.username}</p>
          </div>
          <div>
            <span style={{ color: 'var(--text-secondary)', fontSize: 13 }}>Ad Soyad</span>
            <p style={{ fontSize: 16, fontWeight: 600 }}>{user?.fullname}</p>
          </div>
          <div>
            <span style={{ color: 'var(--text-secondary)', fontSize: 13 }}>E-posta</span>
            <p style={{ fontSize: 16 }}>{user?.email || '-'}</p>
          </div>
          <div>
            <span style={{ color: 'var(--text-secondary)', fontSize: 13 }}>Rol</span>
            <p><span className="badge badge-accent">{user?.role}</span></p>
          </div>
          <div>
            <span style={{ color: 'var(--text-secondary)', fontSize: 13 }}>Bakiye</span>
            <p style={{ fontSize: 20, fontWeight: 800, color: 'var(--accent)' }}>{user?.balance} SMS</p>
          </div>
        </div>

        <div style={{ borderTop: '1px solid var(--border)', paddingTop: 24 }}>
          <h4 style={{ marginBottom: 16 }}>Şifre Değiştir</h4>
          <form onSubmit={handleChangePassword}>
            <div className="form-group">
              <label className="form-label">Mevcut Şifre</label>
              <input className="form-input" type="password" value={oldPassword} onChange={(e) => setOldPassword(e.target.value)} required />
            </div>
            <div className="form-group">
              <label className="form-label">Yeni Şifre</label>
              <input className="form-input" type="password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} required />
            </div>
            <button className="btn btn-primary" disabled={loading}>
              {loading ? 'Güncelleniyor...' : 'Şifreyi Güncelle'}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}

export default Profile;