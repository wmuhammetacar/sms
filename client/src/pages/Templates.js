import React, { useState, useEffect } from 'react';
import API from '../utils/api';
import toast from 'react-hot-toast';
import Icon from '../components/Icon';

function Templates() {
  const [templates, setTemplates] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [showModal, setShowModal] = useState(false);
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');

  useEffect(() => {
    loadTemplates();
  }, []);

  const loadTemplates = () => {
    setLoading(true);
    setError(false);
    API.get('/sms/templates')
      .then((res) => setTemplates(res.data))
      .catch(() => setError(true))
      .finally(() => setLoading(false));
  };

  const handleAdd = async (e) => {
    e.preventDefault();
    if (!title || !content) return toast.error('Başlık ve içerik zorunludur');
    try {
      await API.post('/sms/templates', { title, content });
      toast.success('Şablon eklendi');
      setTitle('');
      setContent('');
      setShowModal(false);
      loadTemplates();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Hata oluştu');
    }
  };

  const handleDelete = async (id) => {
    if (!window.confirm('Bu şablonu silmek istediğinize emin misiniz?')) return;
    try {
      await API.delete(`/sms/templates/${id}`);
      toast.success('Şablon silindi');
      loadTemplates();
    } catch (err) {
      toast.error('Silme başarısız');
    }
  };

  if (loading) return <div className="loading-screen"><div className="spinner"></div></div>;

  return (
    <div>
      <div className="page-header">
        <div>
          <h2 className="page-title">Şablonlar</h2>
        </div>
        <button className="btn btn-primary btn-sm" onClick={() => setShowModal(true)}>
          <Icon name="plus" size={14} /> Yeni Şablon
        </button>
      </div>

      <div className="card">
        {loading ? (
          <div style={{ textAlign: 'center', padding: 40 }}><div className="spinner"></div></div>
        ) : error ? (
          <div className="empty-state">
            <div className="empty-state-icon"><Icon name="alert" /></div>
            <p>Şablonlar yüklenemedi</p>
            <button className="btn btn-secondary" onClick={loadTemplates} style={{ marginTop: 12 }}>Yeniden Dene</button>
          </div>
        ) : templates.length === 0 ? (
          <div className="empty-state">
            <div className="empty-state-icon"><Icon name="templates" /></div>
            <p>Henüz şablon eklenmemiş. Sık kullandığınız mesajları şablon olarak saklayın.</p>
            <button className="btn btn-primary" onClick={() => setShowModal(true)} style={{ marginTop: 12 }}>İlk Şablonu Oluştur</button>
          </div>
        ) : (
          templates.map((t) => (
            <div key={t.id} className="template-item">
              <div>
                <strong>{t.title}</strong>
                <div className="template-preview">{t.content.length > 80 ? t.content.slice(0, 80) + '...' : t.content}</div>
              </div>
              <button className="btn btn-danger btn-sm" onClick={() => handleDelete(t.id)}>Sil</button>
            </div>
          ))
        )}
      </div>

      {showModal && (
        <div className="modal-overlay" onClick={() => setShowModal(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3 className="modal-title">Yeni Şablon</h3>
            <form onSubmit={handleAdd}>
              <div className="form-group">
                <label className="form-label">Başlık</label>
                <input className="form-input" value={title} onChange={(e) => setTitle(e.target.value)} required placeholder="örn: Hoşgeldin mesajı" />
              </div>
              <div className="form-group">
                <label className="form-label">İçerik</label>
                <textarea className="form-textarea" value={content} onChange={(e) => setContent(e.target.value)} rows={4} required placeholder="SMS içeriğini yazın..." />
                <div className="char-count">{content.length} karakter</div>
              </div>
              <div className="modal-actions">
                <button type="button" className="btn btn-secondary" onClick={() => setShowModal(false)}>İptal</button>
                <button type="submit" className="btn btn-primary">Kaydet</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

export default Templates;