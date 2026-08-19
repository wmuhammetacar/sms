import React, { useState, useEffect } from 'react';
import API from '../utils/api';
import toast from 'react-hot-toast';
import { useAuth } from '../context/AuthContext';
import Icon from '../components/Icon';

const emptyForm = { username: '', password: '', fullname: '', email: '', role: 'user', balance: '0', smsPerCredit: '' };

function Users() {
  const { user: currentUser } = useAuth();
  const [users, setUsers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [search, setSearch] = useState('');
  const [showAddBalance, setShowAddBalance] = useState(null);
  const [amount, setAmount] = useState('');
  const [showCreate, setShowCreate] = useState(false);
  const [createForm, setCreateForm] = useState(emptyForm);
  const [editUser, setEditUser] = useState(null);
  const [resetUser, setResetUser] = useState(null);
  const [newPassword, setNewPassword] = useState('');
  const limit = 20;

  useEffect(() => {
    loadUsers();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, search]);

  const loadUsers = () => {
    setLoading(true);
    API.get('/users', { params: { page, limit, search } })
      .then((res) => {
        setUsers(res.data.users);
        setTotal(res.data.total);
      })
      .finally(() => setLoading(false));
  };

  const handleStatusToggle = async (userId, currentStatus) => {
    try {
      await API.put(`/users/${userId}/status`, { is_active: !currentStatus });
      toast.success('Kullanıcı durumu güncellendi');
      loadUsers();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Güncelleme başarısız');
    }
  };

  const handleDelete = async (id) => {
    if (!window.confirm('Bu kullanıcıyı silmek istediğinize emin misiniz? Tüm SMS geçmişi ve verileri silinir.')) return;
    try {
      await API.delete(`/users/${id}`);
      toast.success('Kullanıcı silindi');
      loadUsers();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Silme başarısız');
    }
  };

  const handleAddBalance = async (e) => {
    e.preventDefault();
    if (!amount || parseFloat(amount) <= 0) return toast.error('Geçerli bir miktar girin');
    try {
      await API.post(`/sms/balance/add`, {
        userId: showAddBalance.id,
        amount: parseFloat(amount),
        description: 'Admin tarafından bakiye eklendi',
      });
      toast.success('Bakiye eklendi');
      setShowAddBalance(null);
      setAmount('');
      loadUsers();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Hata oluştu');
    }
  };

  const handleCreate = async (e) => {
    e.preventDefault();
    try {
      await API.post('/users', {
        ...createForm,
        balance: parseFloat(createForm.balance) || 0,
        sms_per_credit: createForm.smsPerCredit === '' ? null : Number(createForm.smsPerCredit),
      });
      toast.success('Kullanıcı oluşturuldu');
      setShowCreate(false);
      setCreateForm(emptyForm);
      loadUsers();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Oluşturma başarısız');
    }
  };

  const handleEdit = async (e) => {
    e.preventDefault();
    try {
      await API.put(`/users/${editUser.id}`, {
        fullname: editUser.fullname,
        email: editUser.email,
        role: editUser.role,
        sms_per_credit: editUser.sms_per_credit === '' || editUser.sms_per_credit == null ? null : Number(editUser.sms_per_credit),
      });
      toast.success('Kullanıcı güncellendi');
      setEditUser(null);
      loadUsers();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Güncelleme başarısız');
    }
  };

  const handleReset = async (e) => {
    e.preventDefault();
    if (newPassword.length < 6) return toast.error('Şifre en az 6 karakter olmalı');
    try {
      await API.put(`/users/${resetUser.id}/password`, { newPassword });
      toast.success('Şifre sıfırlandı');
      setResetUser(null);
      setNewPassword('');
    } catch (err) {
      toast.error(err.response?.data?.error || 'İşlem başarısız');
    }
  };

  const totalPages = Math.ceil(total / limit);

  return (
    <div>
      <div className="page-header">
        <div>
          <h2 className="page-title">Kullanıcı Yönetimi</h2>
        </div>
        <div className="header-actions">
          <input
            className="form-input"
            style={{ width: 220 }}
            value={search}
            onChange={(e) => { setSearch(e.target.value); setPage(1); }}
            placeholder="Kullanıcı ara..."
          />
          <button className="btn btn-primary" onClick={() => { setCreateForm(emptyForm); setShowCreate(true); }}>
            <Icon name="plus" size={15} /> Kullanıcı Ekle
          </button>
        </div>
      </div>

      <div className="card">
        {loading ? (
          <div style={{ textAlign: 'center', padding: 40 }}><div className="spinner"></div></div>
        ) : (
          <>
            <div className="table-wrapper">
              <table className="table">
                <thead>
                  <tr>
                    <th>Kullanıcı</th>
                    <th>Ad Soyad</th>
                    <th>E-posta</th>
                    <th>Rol</th>
                    <th>Bakiye</th>
                    <th>Fiyat</th>
                    <th>Durum</th>
                    <th>Tarih</th>
                    <th>İşlemler</th>
                  </tr>
                </thead>
                <tbody>
                  {users.map((u) => (
                    <tr key={u.id}>
                      <td style={{ fontWeight: 600 }}>{u.username}</td>
                      <td>{u.fullname}</td>
                      <td>{u.email || '-'}</td>
                      <td><span className={`badge ${u.role === 'admin' ? 'badge-accent' : 'badge-warning'}`}>{u.role}</span></td>
                      <td style={{ fontWeight: 700, color: 'var(--accent)' }}>{u.balance} SMS</td>
                      <td style={{ fontSize: 13 }}>
                        {u.sms_per_credit ? `${u.sms_per_credit} kredi/SMS` : <span className="form-hint">küresel</span>}
                      </td>
                      <td>
                        <span className={`badge ${u.is_active ? 'badge-success' : 'badge-danger'}`}>
                          {u.is_active ? 'Aktif' : 'Pasif'}
                        </span>
                      </td>
                      <td style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                        {new Date(u.created_at).toLocaleString('tr-TR')}
                      </td>
                      <td>
                        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                          <button className="btn btn-sm btn-secondary" onClick={() => setShowAddBalance(u)}>Bakiye</button>
                          <button className="btn btn-sm btn-secondary" onClick={() => setEditUser({ ...u })}>Düzenle</button>
                          <button className="btn btn-sm btn-secondary" onClick={() => { setResetUser(u); setNewPassword(''); }}>Şifre</button>
                          <button className="btn btn-sm btn-secondary" onClick={() => handleStatusToggle(u.id, u.is_active)} disabled={u.id === currentUser?.id}>
                            {u.is_active ? 'Pasif' : 'Aktif'}
                          </button>
                          <button className="btn btn-sm btn-danger" onClick={() => handleDelete(u.id)} disabled={u.id === currentUser?.id}>Sil</button>
                        </div>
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

      {showCreate && (
        <div className="modal-overlay" onClick={() => setShowCreate(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3 className="modal-title">Yeni Kullanıcı</h3>
            <form onSubmit={handleCreate}>
              <div className="form-group">
                <label className="form-label">Kullanıcı Adı *</label>
                <input className="form-input" value={createForm.username} onChange={(e) => setCreateForm({ ...createForm, username: e.target.value })} required minLength={3} />
              </div>
              <div className="form-group">
                <label className="form-label">Şifre * (en az 6 karakter)</label>
                <input className="form-input" type="password" value={createForm.password} onChange={(e) => setCreateForm({ ...createForm, password: e.target.value })} required minLength={6} />
              </div>
              <div className="form-group">
                <label className="form-label">Ad Soyad *</label>
                <input className="form-input" value={createForm.fullname} onChange={(e) => setCreateForm({ ...createForm, fullname: e.target.value })} required />
              </div>
              <div className="form-group">
                <label className="form-label">E-posta</label>
                <input className="form-input" type="email" value={createForm.email} onChange={(e) => setCreateForm({ ...createForm, email: e.target.value })} />
              </div>
              <div style={{ display: 'flex', gap: 12 }}>
                <div className="form-group" style={{ flex: 1 }}>
                  <label className="form-label">Rol</label>
                  <select className="form-select" value={createForm.role} onChange={(e) => setCreateForm({ ...createForm, role: e.target.value })}>
                    <option value="user">Kullanıcı</option>
                    <option value="admin">Admin</option>
                  </select>
                </div>
                <div className="form-group" style={{ flex: 1 }}>
                  <label className="form-label">Başlangıç Bakiyesi</label>
                  <input className="form-input" type="number" min="0" value={createForm.balance} onChange={(e) => setCreateForm({ ...createForm, balance: e.target.value })} />
                </div>
              </div>
              <div className="form-group">
                <label className="form-label">SMS Başına Kredi (boş = küresel ayar)</label>
                <input className="form-input" type="number" min="0" step="0.1" value={createForm.smsPerCredit} onChange={(e) => setCreateForm({ ...createForm, smsPerCredit: e.target.value })} placeholder="küresel" />
              </div>
              <div className="modal-actions">
                <button type="button" className="btn btn-secondary" onClick={() => setShowCreate(false)}>İptal</button>
                <button type="submit" className="btn btn-primary">Oluştur</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {editUser && (
        <div className="modal-overlay" onClick={() => setEditUser(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3 className="modal-title">{editUser.username} - Düzenle</h3>
            <form onSubmit={handleEdit}>
              <div className="form-group">
                <label className="form-label">Ad Soyad</label>
                <input className="form-input" value={editUser.fullname || ''} onChange={(e) => setEditUser({ ...editUser, fullname: e.target.value })} required />
              </div>
              <div className="form-group">
                <label className="form-label">E-posta</label>
                <input className="form-input" type="email" value={editUser.email || ''} onChange={(e) => setEditUser({ ...editUser, email: e.target.value })} />
              </div>
              <div className="form-group">
                <label className="form-label">Rol</label>
                <select className="form-select" value={editUser.role} onChange={(e) => setEditUser({ ...editUser, role: e.target.value })}>
                  <option value="user">Kullanıcı</option>
                  <option value="admin">Admin</option>
                </select>
              </div>
              <div className="form-group">
                <label className="form-label">SMS Başına Kredi (boş = küresel ayar)</label>
                <input
                  className="form-input"
                  type="number"
                  min="0"
                  step="0.1"
                  value={editUser.sms_per_credit ?? ''}
                  onChange={(e) => setEditUser({ ...editUser, sms_per_credit: e.target.value })}
                  placeholder="küresel"
                />
              </div>
              <div className="modal-actions">
                <button type="button" className="btn btn-secondary" onClick={() => setEditUser(null)}>İptal</button>
                <button type="submit" className="btn btn-primary">Kaydet</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {resetUser && (
        <div className="modal-overlay" onClick={() => setResetUser(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3 className="modal-title">{resetUser.username} - Şifre Sıfırla</h3>
            <form onSubmit={handleReset}>
              <div className="form-group">
                <label className="form-label">Yeni Şifre (en az 6 karakter)</label>
                <input className="form-input" type="password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} required minLength={6} />
              </div>
              <div className="modal-actions">
                <button type="button" className="btn btn-secondary" onClick={() => setResetUser(null)}>İptal</button>
                <button type="submit" className="btn btn-primary">Sıfırla</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {showAddBalance && (
        <div className="modal-overlay" onClick={() => setShowAddBalance(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3 className="modal-title">{showAddBalance.username} - Bakiye Ekle</h3>
            <p style={{ color: 'var(--text-secondary)', fontSize: 14, marginBottom: 16 }}>
              Mevcut bakiye: {showAddBalance.balance} SMS
            </p>
            <form onSubmit={handleAddBalance}>
              <div className="form-group">
                <label className="form-label">Eklenecek Miktar (SMS)</label>
                <input
                  className="form-input"
                  type="number"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  min="1"
                  required
                  placeholder="100"
                />
              </div>
              <div className="modal-actions">
                <button type="button" className="btn btn-secondary" onClick={() => setShowAddBalance(null)}>İptal</button>
                <button type="submit" className="btn btn-green">Bakiye Ekle</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

export default Users;
