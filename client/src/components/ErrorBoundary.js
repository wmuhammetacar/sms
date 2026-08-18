import React from 'react';
import Icon from './Icon';

// React 18: render hatası tüm uygulamayı karartmasın; şık bir hata ekranı göster.
class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error) {
    console.error('[ErrorBoundary]', error);
  }

  render() {
    if (this.state.error) {
      return (
        <div className="card" style={{ padding: 32, textAlign: 'center', marginTop: 24 }}>
          <div className="empty-state-icon"><Icon name="alert" /></div>
          <h3 style={{ margin: '8px 0' }}>Beklenmeyen bir hata oluştu</h3>
          <p style={{ color: 'var(--text-secondary)', fontSize: 14, marginBottom: 16 }}>
            Sayfa yüklenirken bir sorun yaşandı. Lütfen yeniden deneyin.
          </p>
          <button className="btn btn-primary" onClick={() => window.location.reload()}>
            Yeniden Yükle
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

export default ErrorBoundary;