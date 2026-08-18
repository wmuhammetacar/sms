import React, { useState, useEffect } from 'react';
import API from '../utils/api';
import toast from 'react-hot-toast';
import Pagination from '../components/Pagination';
import Icon from '../components/Icon';

function Contacts() {
  const [contacts, setContacts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [search, setSearch] = useState('');
  const limit = 50;
  const [showModal, setShowModal] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [form, setForm] = useState({ phone: '', fullname: '', group_name: '' });
  const [importText, setImportText] = useState('');
  const [showImport, setShowImport] = useState(false);
  const [exporting, setExporting] = useState(false);

  useEffect(() => {
    loadContacts();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, search]);

  const loadContacts = () => {
    setLoading(true);
    setError(null);
    API.get('/sms/contacts', { params: { page, limit, search } })
      .then((res) => {
        setContacts(res.data.contacts || []);
        setTotal(res.data.total || 0);
      })
      .catch(() => setError('Kişiler yüklenemedi'))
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

  const handleEdit = async (e) => {
    e.preventDefault();
    if (!form.phone) return toast.error('Telefon numarası zorunludur');
    try {
      await API.put(`/sms/contacts/${editingId}`, form);
      toast.success('Kişi güncellendi');
      setForm({ phone: '', fullname: '', group_name: '' });
      setEditingId(null);
      setShowModal(false);
      loadContacts();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Güncelleme başarısız');
    }
  };

  const openEdit = (c) => {
    setEditingId(c.id);
    setForm({ phone: c.phone, fullname: c.fullname || '', group_name: c.group_name || '' });
    setShowModal(true);
  };

  const handleExport = async () => {
    setExporting(true);
    try {
      const rows = await API.get('/sms/contacts/select');
      const esc = (v) => `"${(v || '').replace(/"/g, '""')}"`;
      const csv = ['"phone","fullname","group_name"', ...rows.data.map((r) => [esc(r.phone), esc(r.fullname), esc(r.group_name)].join(','))].join('\n');
      const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `kisiler-${new Date().toISOString().slice(0, 10)}.csv`;
      a.click();
      URL.revokeObjectURL(url);
      toast.success(`${rows.data.length} kişi dışa aktarıldı`);
    } catch (err) {
      toast.error('Dışa aktarma başarısız');
    } finally {
      setExporting(false);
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

  // Metni satırlara böler, her satırda ayracı (virgül, noktalı virgül veya tab) otomatik algılar.
  const parseContactText = (text) => {
    const out = [];
    for (const rawLine of text.split('\n')) {
      const line = rawLine.trim();
      if (!line) continue;
      const delimiter = line.includes('\t') ? '\t' : line.includes(';') ? ';' : ',';
      const parts = line.split(delimiter).map((p) => p.trim());
      if (parts[0]) out.push({ phone: parts[0], fullname: parts[1] || '', group_name: parts[2] || 'Genel' });
    }
    return out;
  };

  // vCard (.vcf) içeriğinden isim (FN) ve telefon (TEL) çıkarır.
  const parseVCard = (text) => {
    const out = [];
    const cards = text.split(/END:VCARD/i);
    for (const card of cards) {
      const nameMatch = card.match(/FN[^:]*:(.+)/i);
      const telMatch = card.match(/TEL[^:]*:(.+)/i);
      if (telMatch) {
        out.push({ phone: telMatch[1].trim(), fullname: nameMatch ? nameMatch[1].trim() : '', group_name: 'Genel' });
      }
    }
    return out;
  };

  const sendBulk = async (list) => {
    if (list.length === 0) return toast.error('İçe aktarılacak geçerli kişi bulunamadı');
    try {
      const res = await API.post('/sms/contacts/bulk', { contacts: list });
      toast.success(res.data.message);
      setShowImport(false);
      setImportText('');
      loadContacts();
    } catch (err) {
      toast.error(err.response?.data?.error || 'İçe aktarma başarısız');
    }
  };

  const handleImport = () => sendBulk(parseContactText(importText));

  const handleFile = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
      const text = ev.target.result;
      const list = /\.vcf$/i.test(file.name) || /BEGIN:VCARD/i.test(text)
        ? parseVCard(text)
        : parseContactText(text);
      sendBulk(list);
    };
    reader.readAsText(file);
    e.target.value = '';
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
      <div className="page-header">
        <div>
          <h2 className="page-title">Kişiler <span className="page-title-count">({contacts.length} / {total} gösteriliyor)</span></h2>
        </div>
        <div className="header-actions">
          <input
            className="form-input"
            style={{ width: 200 }}
            value={search}
            onChange={(e) => { setSearch(e.target.value); setPage(1); }}
            placeholder="Telefon veya isim ara..."
          />
          <button className="btn btn-secondary btn-sm" onClick={() => setShowImport(true)}>
            <Icon name="upload" size={14} /> İçe Aktar
          </button>
          <button className="btn btn-secondary btn-sm" onClick={handleExport} disabled={exporting}>
            <Icon name="download" size={14} /> {exporting ? 'Aktarılıyor...' : 'Dışa Aktar'}
          </button>
          <button className="btn btn-primary btn-sm" onClick={() => setShowModal(true)}>
            <Icon name="plus" size={14} /> Kişi Ekle
          </button>
        </div>
      </div>

      <div className="card">
        {error ? (
          <div className="empty-state">
            <div className="empty-state-icon"><Icon name="alert" /></div>
            <p>{error}</p>
            <button className="btn btn-secondary" onClick={loadContacts} style={{ marginTop: 12 }}>Yeniden Dene</button>
          </div>
        ) : contacts.length === 0 ? (
          <div className="empty-state">
            <div className="empty-state-icon"><Icon name="contacts" /></div>
            <p>Henüz kişi eklenmemiş. İlk kişinizi ekleyin veya CSV/vCard dosyasıyla toplu içe aktarın.</p>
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
                  <div style={{ display: 'flex', gap: 6 }}>
                    <button className="btn btn-secondary btn-sm" onClick={() => openEdit(c)}>
                      Düzenle
                    </button>
                    <button className="btn btn-danger btn-sm" onClick={() => handleDelete(c.id)}>
                      Sil
                    </button>
                  </div>
                </div>
              ))}
            </div>
          ))
        )}
      </div>

      <Pagination page={page} total={total} limit={limit} onChange={setPage} />

      {showModal && (
        <div className="modal-overlay" onClick={() => { setShowModal(false); setEditingId(null); }}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3 className="modal-title">{editingId ? 'Kişiyi Düzenle' : 'Yeni Kişi Ekle'}</h3>
            <form onSubmit={editingId ? handleEdit : handleAdd}>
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
                <button type="button" className="btn btn-secondary" onClick={() => { setShowModal(false); setEditingId(null); }}>İptal</button>
                <button type="submit" className="btn btn-primary">{editingId ? 'Kaydet' : 'Ekle'}</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {showImport && (
        <div className="modal-overlay" onClick={() => setShowImport(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3 className="modal-title">Toplu İçe Aktar</h3>
            <div style={{ marginBottom: 16 }}>
              <label className="form-label">Dosyadan (CSV / vCard .vcf)</label>
              <input type="file" accept=".csv,.txt,.vcf,text/csv,text/vcard" onChange={handleFile} className="form-input" />
              <p style={{ color: 'var(--text-secondary)', fontSize: 12, marginTop: 4 }}>
                Excel'den CSV olarak kaydedip yükleyin veya telefon rehberi .vcf dosyası seçin.
              </p>
            </div>
            <div style={{ borderTop: '1px solid var(--border)', paddingTop: 12 }}>
              <label className="form-label">Veya yapıştırın</label>
              <p style={{ color: 'var(--text-secondary)', fontSize: 12, marginBottom: 8 }}>
                Her satıra bir kişi: telefon, isim, grup (virgül, noktalı virgül veya tab ile ayrılabilir)
              </p>
              <textarea
                className="form-textarea"
                value={importText}
                onChange={(e) => setImportText(e.target.value)}
                placeholder={'05301234567,Ahmet Yılmaz,Müşteriler\n05302345678;Mehmet Kaya;Bayiler'}
                rows={6}
              />
            </div>
            <div className="modal-actions">
              <button className="btn btn-secondary" onClick={() => setShowImport(false)}>İptal</button>
              <button className="btn btn-primary" onClick={handleImport}>Yapıştırılanı İçe Aktar</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default Contacts;