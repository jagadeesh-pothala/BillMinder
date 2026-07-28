import { auth } from "./firebase-config.js";

import {
  signInWithEmailAndPassword,
  GoogleAuthProvider,
  signInWithPopup,
  sendPasswordResetEmail,
  onAuthStateChanged
} from "https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js";

onAuthStateChanged(auth, (user) => {
  if (user) {
    window.location.replace('index.html');
  }
});

// Show/hide error and success messages
function showError(message) {
  const errorDiv = document.getElementById('errorMessage');
  if (errorDiv) {
    errorDiv.textContent = message;
    errorDiv.classList.remove('hidden');
    setTimeout(() => {
      errorDiv.classList.add('hidden');
    }, 5000);
  }
}

function showSuccess(message) {
  const successDiv = document.getElementById('successMessage');
  if (successDiv) {
    successDiv.textContent = message;
    successDiv.classList.remove('hidden');
    setTimeout(() => {
      successDiv.classList.add('hidden');
    }, 3000);
  }
}

// Toggle password visibility
window.togglePassword = function() {
  const passwordInput = document.getElementById('password');
  if (passwordInput) {
    const type = passwordInput.type === 'password' ? 'text' : 'password';
    passwordInput.type = type;
  }
};

// Handle login form submission
window.handleLogin = async (event) => {
  event.preventDefault();
  
  const email = document.getElementById('email').value.trim();
  const password = document.getElementById('password').value;
  const loginForm = document.getElementById('loginForm');
  const loginBtn = loginForm.querySelector('button[type="submit"]');
  
  // Validation
  if (!email || !password) {
    showError('Please enter both email and password');
    return;
  }

  try {
    loginBtn.disabled = true;
    loginBtn.innerHTML = '<span class="spinner"></span>';
    
    console.log('Attempting login with email:', email);
    
    await signInWithEmailAndPassword(auth, email, password);
    console.log('Login successful');
    
    showSuccess('Login successful! Redirecting...');
    
    setTimeout(() => {
      window.location.replace('index.html');
    }, 1500);
  } catch (error) {
    console.error('Login error:', error.code, error.message);
    
    loginBtn.disabled = false;
    loginBtn.innerHTML = '<span>Sign In</span>';
    
    let errorMessage = 'Login failed. Please try again.';
    if (error.code === 'auth/user-not-found') {
      errorMessage = 'No account found with this email.';
    } else if (error.code === 'auth/wrong-password') {
      errorMessage = 'Incorrect password.';
    } else if (error.code === 'auth/invalid-email') {
      errorMessage = 'Invalid email address.';
    } else if (error.code === 'auth/too-many-requests') {
      errorMessage = 'Too many failed login attempts. Please try again later.';
    } else if (error.code === 'auth/network-request-failed') {
      errorMessage = 'Network error. Please check your connection and try again.';
    }
    showError(errorMessage);
  }
};

// Handle Google login
window.handleGoogleLogin = async function() {
  const googleBtn = document.querySelector('.btn-google');
  
  const provider = new GoogleAuthProvider();

  try {
    googleBtn.disabled = true;
    googleBtn.innerHTML = '<span class="btn-google-icon">⏳</span><span>Signing in...</span>';
    
    await signInWithPopup(auth, provider);
    showSuccess('Google login successful! Redirecting...');
    
    setTimeout(() => {
      window.location.replace('index.html');
    }, 1500);
  } catch (error) {
    googleBtn.disabled = false;
    googleBtn.innerHTML = '<span class="btn-google-icon">🔐</span><span>Google</span>';
    
    if (error.code !== 'auth/popup-closed-by-user') {
      showError(error.message || error);
    }
  }
};

// Handle Forgot Password
window.handleForgotPassword = async (event) => {
  event.preventDefault();
  const email = document.getElementById('email').value.trim();
  if (!email) {
    showError('Please enter your email address in the Email field first.');
    return;
  }

  try {
    console.log('Sending password reset email to:', email);
    await sendPasswordResetEmail(auth, email);
    showSuccess('Password reset link sent to your email.');
  } catch (error) {
    console.error('Password reset error:', error.code, error.message);
    let errorMessage = 'Failed to send password reset email. Please try again.';
    if (error.code === 'auth/user-not-found') {
      errorMessage = 'No account found with this email address.';
    } else if (error.code === 'auth/invalid-email') {
      errorMessage = 'Invalid email address.';
    }
    showError(errorMessage);
  }
};