import React, { useState, useEffect } from 'react';
import API from '../utils/api';
import toast from 'react-hot-toast';

function Users() {
  const [users, setUsers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [search, setSearch] = useState('');
  const [showAddBalance, setShowAddBalance] = useState(null);
  const [amount, setAmount] = useState('');
  const limit = 20;

  useEffect(() => {
    loadUsers();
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
      toast.error('Güncelleme başarısız');
    }
  };

  const handleDelete = async (id) => {
    if (!confirm('Bu kullanıcıyı silmek istediğinize emin misiniz?')) return;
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

  const totalPages = Math.ceil(total / limit);

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 24 }}>
        <h2 style={{ fontSize: '22px', fontWeight: 700 }}>Kullanıcı Yönetimi</h2>
        <input
          className="form-input"
          style={{ width: 250 }}
          value={search}
          onChange={(e) => { setSearch(e.target.value); setPage(1); }}
          placeholder="Kullanıcı ara..."
        />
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
                      <td>
                        <span className={`badge ${u.is_active ? 'badge-success' : 'badge-danger'}`}>
                          {u.is_active ? 'Aktif' : 'Pasif'}
                        </span>
                      </td>
                      <td style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                        {new Date(u.created_at).toLocaleString('tr-TR')}
                      </td>
                      <td>
                        <div style={{ display: 'flex', gap: 6 }}>
                          <button className="btn btn-sm btn-secondary" onClick={() => setShowAddBalance(u)}>Bakiye</button>
                          <button
                            className="btn btn-sm btn-secondary"
                            onClick={() => handleStatusToggle(u.id, u.is_active)}
                          >
                            {u.is_active ? 'Pasif' : 'Aktif'}
                          </button>
                          <button className="btn btn-sm btn-danger" onClick={() => handleDelete(u.id)}>Sil</button>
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
                <button disabled={page >= totalPages} onClick={() => setPage(page + 1)}>Sonraki</button>
              </div>
            )}
          </>
        )}
      </div>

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