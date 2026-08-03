import React, { useState, useEffect } from 'react';
import API from '../utils/api';
import toast from 'react-hot-toast';

function Contacts() {
  const [contacts, setContacts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showModal, setShowModal] = useState(false);
  const [form, setForm] = useState({ phone: '', fullname: '', group_name: '' });
  const [importText, setImportText] = useState('');
  const [showImport, setShowImport] = useState(false);

  useEffect(() => {
    loadContacts();
  }, []);

  const loadContacts = () => {
    API.get('/sms/contacts')
      .then((res) => setContacts(res.data))
      .catch(() => {})
      .finally(() => setLoading(false));
  };

  const handleAdd = async (e) => {
    e.preventDefault();
    if (!form.phone) return toast.error('Telefon numarası zorunludur');
    try {
      await API.post('/sms/contacts', form);
      toast.success('Kişi eklendi');
      setForm({ phone: '', fullname: '', group_name: '' });
      setShowModal(false);
      loadContacts();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Hata oluştu');
    }
  };

  const handleDelete = async (id) => {
    if (!window.confirm('Bu kişiyi silmek istediğinize emin misiniz?')) return;
    try {
      await API.delete(`/sms/contacts/${id}`);
      toast.success('Kişi silindi');
      loadContacts();
    } catch (err) {
      toast.error('Silme başarısız');
    }
  };

  const handleImport = async () => {
    const lines = importText.split('\n').filter((l) => l.trim());
    let count = 0;
    for (const line of lines) {
      const parts = line.split(',').map((p) => p.trim());
      if (parts[0]) {
        try {
          await API.post('/sms/contacts', {
            phone: parts[0],
            fullname: parts[1] || '',
            group_name: parts[2] || '',
          });
          count++;
        } catch (e) {}
      }
    }
    toast.success(`${count} kişi içe aktarıldı`);
    setShowImport(false);
    setImportText('');
    loadContacts();
  };

  const groupedContacts = contacts.reduce((groups, contact) => {
    const key = contact.group_name || 'Genel';
    if (!groups[key]) groups[key] = [];
    groups[key].push(contact);
    return groups;
  }, {});

  if (loading) return <div className="loading-screen"><div className="spinner"></div></div>;

  return (
    <div>
      <div className="card-header" style={{ padding: 0, marginBottom: 20 }}>
        <h2 style={{ fontSize: '22px', fontWeight: 700 }}>Kişiler ({contacts.length})</h2>
        <div style={{ display: 'flex', gap: 8 }}>
          <button className="btn btn-secondary btn-sm" onClick={() => setShowImport(true)}>
            📥 İçe Aktar
          </button>
          <button className="btn btn-primary btn-sm" onClick={() => setShowModal(true)}>
            + Kişi Ekle
          </button>
        </div>
      </div>

      <div className="card">
        {contacts.length === 0 ? (
          <div className="empty-state">
            <div className="empty-state-icon">👥</div>
            <p>Henüz kişi eklenmemiş</p>
            <button className="btn btn-primary" onClick={() => setShowModal(true)} style={{ marginTop: 12 }}>
              İlk Kişiyi Ekle
            </button>
          </div>
        ) : (
          Object.entries(groupedContacts).map(([group, groupContacts]) => (
            <div key={group} className="grouped-contacts">
              <div className="group-contacts-title" style={{ marginBottom: 12 }}>
                <span className="group-tag">{group}</span>
                <span style={{ fontSize: 13, color: 'var(--text-secondary)' }}>{groupContacts.length} kişi</span>
              </div>
              {groupContacts.map((c) => (
                <div key={c.id} className="contact-item">
                  <div>
                    <strong>{c.fullname || c.phone}</strong>
                    <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{c.phone}</div>
                  </div>
                  <button className="btn btn-danger btn-sm" onClick={() => handleDelete(c.id)}>
                    Sil
                  </button>
                </div>
              ))}
            </div>
          ))
        )}
      </div>

      {showModal && (
        <div className="modal-overlay" onClick={() => setShowModal(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3 className="modal-title">Yeni Kişi Ekle</h3>
            <form onSubmit={handleAdd}>
              <div className="form-group">
                <label className="form-label">Telefon Numarası *</label>
                <input className="form-input" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} required placeholder="+905XXXXXXXXX" />
              </div>
              <div className="form-group">
                <label className="form-label">Ad Soyad</label>
                <input className="form-input" value={form.fullname} onChange={(e) => setForm({ ...form, fullname: e.target.value })} placeholder="Ahmet Yılmaz" />
              </div>
              <div className="form-group">
                <label className="form-label">Grup</label>
                <input className="form-input" value={form.group_name} onChange={(e) => setForm({ ...form, group_name: e.target.value })} placeholder="Genel" />
              </div>
              <div className="modal-actions">
                <button type="button" className="btn btn-secondary" onClick={() => setShowModal(false)}>İptal</button>
                <button type="submit" className="btn btn-primary">Ekle</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {showImport && (
        <div className="modal-overlay" onClick={() => setShowImport(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3 className="modal-title">Toplu İçe Aktar</h3>
            <p style={{ color: 'var(--text-secondary)', fontSize: 13, marginBottom: 12 }}>
              Her satıra bir kişi: telefon,isim,grup
            </p>
            <textarea
              className="form-textarea"
              value={importText}
              onChange={(e) => setImportText(e.target.value)}
              placeholder={'+905301234567,Ahmet,İş\n+905302345678,Mehmet,Arkadaşlar'}
              rows={8}
            />
            <div className="modal-actions">
              <button className="btn btn-secondary" onClick={() => setShowImport(false)}>İptal</button>
              <button className="btn btn-primary" onClick={handleImport}>İçe Aktar</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default Contacts;