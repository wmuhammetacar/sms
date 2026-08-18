import React, { useState, useEffect } from 'react';
import { useAuth } from '../context/AuthContext';
import { useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';
import API from '../utils/api';

function Login() {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [isRegister, setIsRegister] = useState(false);
  const [fullname, setFullname] = useState('');
  const [email, setEmail] = useState('');
  const [publicRegister, setPublicRegister] = useState(false);
  const { login, register } = useAuth();
  const navigate = useNavigate();

  useEffect(() => {
    API.get('/auth/config')
      .then((res) => setPublicRegister(!!res.data.publicRegister))
      .catch(() => setPublicRegister(false));
  }, []);

  const handleSubmit = async (e) => {
    e.preventDefault();
    try {
      if (isRegister) {
        await register(username, password, fullname, email);
        toast.success('Kayıt başarılı! Şimdi giriş yapabilirsiniz.');
        setIsRegister(false);
      } else {
        await login(username, password);
        toast.success('Giriş başarılı!');
        navigate('/');
      }
    } catch (err) {
      toast.error(err.response?.data?.error || 'Bir hata oluştu');
    }
  };

  return (
    <div className="auth-container">
      <div className="auth-card">
        <div className="auth-brand">
          <div className="auth-logo">
            <span className="auth-logo-mark">S</span>
            SMS PANEL
          </div>
        </div>
        <p className="auth-subtitle">{isRegister ? 'Yeni hesap oluştur' : 'Hesabına giriş yap'}</p>

        <form onSubmit={handleSubmit} className="auth-form">
          <input
            className="form-input"
            type="text"
            placeholder="Kullanıcı adı"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            required
          />
          {isRegister && (
            <>
              <input
                className="form-input"
                type="text"
                placeholder="Ad Soyad"
                value={fullname}
                onChange={(e) => setFullname(e.target.value)}
                required
              />
              <input
                className="form-input"
                type="email"
                placeholder="E-posta (opsiyonel)"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </>
          )}
          <input
            className="form-input"
            type="password"
            placeholder="Şifre"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
          />
          <button className="btn btn-primary btn-block auth-submit" type="submit">
            {isRegister ? 'Kayıt Ol' : 'Giriş Yap'}
          </button>
        </form>

        {publicRegister && (
          <p className="auth-footer" onClick={() => setIsRegister(!isRegister)}>
            {isRegister ? 'Zaten hesabın var mı? Giriş yap' : 'Hesabın yok mu? Kayıt ol'}
          </p>
        )}
      </div>
    </div>
  );
}

export default Login;