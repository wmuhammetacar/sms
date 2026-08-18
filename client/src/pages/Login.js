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
    <div style={styles.container}>
      <div style={styles.card}>
        <div style={styles.logo}>SMS PANEL</div>
        <p style={styles.subtitle}>{isRegister ? 'Yeni hesap oluştur' : 'Hesabına giriş yap'}</p>

        <form onSubmit={handleSubmit} style={styles.form}>
          <input
            style={styles.input}
            type="text"
            placeholder="Kullanıcı adı"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            required
          />
          {isRegister && (
            <>
              <input
                style={styles.input}
                type="text"
                placeholder="Ad Soyad"
                value={fullname}
                onChange={(e) => setFullname(e.target.value)}
                required
              />
              <input
                style={styles.input}
                type="email"
                placeholder="E-posta (opsiyonel)"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </>
          )}
          <input
            style={styles.input}
            type="password"
            placeholder="Şifre"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
          />
          <button style={styles.button} type="submit">
            {isRegister ? 'Kayıt Ol' : 'Giriş Yap'}
          </button>
        </form>

        {publicRegister && (
          <p style={styles.toggle} onClick={() => setIsRegister(!isRegister)}>
            {isRegister ? 'Zaten hesabın var mı? Giriş yap' : 'Hesabın yok mu? Kayıt ol'}
          </p>
        )}
      </div>
    </div>
  );
}

const styles = {
  container: {
    display: 'flex',
    justifyContent: 'center',
    alignItems: 'center',
    minHeight: '100vh',
    background: 'linear-gradient(135deg, #0f0c29, #302b63, #24243e)',
    padding: '20px',
  },
  card: {
    background: 'rgba(255,255,255,0.05)',
    backdropFilter: 'blur(20px)',
    borderRadius: '16px',
    padding: '40px',
    width: '100%',
    maxWidth: '420px',
    boxShadow: '0 20px 60px rgba(0,0,0,0.3)',
    border: '1px solid rgba(255,255,255,0.1)',
  },
  logo: {
    fontSize: '28px',
    fontWeight: '800',
    color: '#fff',
    textAlign: 'center',
    letterSpacing: '4px',
    marginBottom: '8px',
  },
  subtitle: {
    color: 'rgba(255,255,255,0.6)',
    textAlign: 'center',
    fontSize: '14px',
    marginBottom: '32px',
  },
  form: {
    display: 'flex',
    flexDirection: 'column',
    gap: '14px',
  },
  input: {
    padding: '14px 16px',
    borderRadius: '10px',
    border: '1px solid rgba(255,255,255,0.15)',
    background: 'rgba(255,255,255,0.06)',
    color: '#fff',
    fontSize: '15px',
    outline: 'none',
    transition: 'border 0.2s',
  },
  button: {
    padding: '14px',
    borderRadius: '10px',
    border: 'none',
    background: 'linear-gradient(135deg, #667eea, #764ba2)',
    color: '#fff',
    fontSize: '16px',
    fontWeight: '600',
    cursor: 'pointer',
    transition: 'transform 0.2s, box-shadow 0.2s',
    marginTop: '8px',
  },
  toggle: {
    color: 'rgba(255,255,255,0.5)',
    textAlign: 'center',
    marginTop: '20px',
    fontSize: '13px',
    cursor: 'pointer',
    textDecoration: 'underline',
  },
};

export default Login;