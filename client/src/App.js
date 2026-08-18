import React from 'react';
import { BrowserRouter, Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { AuthProvider, useAuth } from './context/AuthContext';
import { Toaster } from 'react-hot-toast';
import Login from './pages/Login';
import Dashboard from './pages/Dashboard';
import SendSMS from './pages/SendSMS';
import History from './pages/History';
import Campaigns from './pages/Campaigns';
import CampaignDetail from './pages/CampaignDetail';
import Contacts from './pages/Contacts';
import OptOuts from './pages/OptOuts';
import InvalidNumbers from './pages/InvalidNumbers';
import Templates from './pages/Templates';
import Users from './pages/Users';
import Settings from './pages/Settings';
import Profile from './pages/Profile';
import Layout from './components/Layout';

function PrivateRoute({ children }) {
  const { user, loading } = useAuth();
  const location = useLocation();
  if (loading) {
    return <div className="loading-screen"><div className="spinner"></div></div>;
  }
  if (!user) return <Navigate to="/login" />;
  // İlk girişte şifre değişimi zorunlu ise kullanıcıyı profil sayfasına yönlendir
  if (user.mustChangePassword && location.pathname !== '/profile') {
    return <Navigate to="/profile" />;
  }
  return children;
}

function AdminRoute({ children }) {
  const { user, loading } = useAuth();
  if (loading) {
    return <div className="loading-screen"><div className="spinner"></div></div>;
  }
  if (!user) return <Navigate to="/login" />;
  if (user.role !== 'admin') return <Navigate to="/" />;
  return children;
}

function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <Toaster
          position="top-right"
          toastOptions={{
            style: {
              background: '#ffffff',
              color: '#12233f',
              border: '1px solid #e2e9f2',
              borderRadius: '10px',
              boxShadow: '0 2px 12px rgba(18,35,63,0.12)',
              fontSize: '14px',
              padding: '12px 16px',
            },
            success: { iconTheme: { primary: '#15803d', secondary: '#ffffff' } },
            error: { iconTheme: { primary: '#ca2b2f', secondary: '#ffffff' } },
          }}
        />
        <Routes>
          <Route path="/login" element={<Login />} />
          <Route path="/" element={<PrivateRoute><Layout /></PrivateRoute>}>
            <Route index element={<Dashboard />} />
            <Route path="send" element={<SendSMS />} />
            <Route path="history" element={<History />} />
            <Route path="campaigns" element={<Campaigns />} />
            <Route path="campaigns/:id" element={<CampaignDetail />} />
            <Route path="contacts" element={<Contacts />} />
            <Route path="opt-outs" element={<OptOuts />} />
            <Route path="invalid-numbers" element={<InvalidNumbers />} />
            <Route path="templates" element={<Templates />} />
            <Route path="profile" element={<Profile />} />
            <Route path="admin/users" element={<AdminRoute><Users /></AdminRoute>} />
            <Route path="admin/settings" element={<AdminRoute><Settings /></AdminRoute>} />
          </Route>
        </Routes>
      </AuthProvider>
    </BrowserRouter>
  );
}

export default App;