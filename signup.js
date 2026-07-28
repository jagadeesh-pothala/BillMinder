import { auth, db } from "./firebase-config.js";

import {
  createUserWithEmailAndPassword,
  GoogleAuthProvider,
  signInWithPopup,
  updateProfile
} from "https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js";

import {
  doc,
  setDoc,
  getDoc,
  serverTimestamp
} from "https://www.gstatic.com/firebasejs/11.10.0/firebase-firestore.js";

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

// Validate password strength
function validatePasswordStrength(password) {
  const hasLength = password.length >= 8;
  const hasUpper = /[A-Z]/.test(password);
  const hasNumberOrSymbol = /[0-9!@#$%^&*(),.?":{}|<>]/.test(password);
  
  return hasLength && hasUpper && hasNumberOrSymbol;
}

// Update password strength display
window.updatePasswordStrength = function() {
  const password = document.getElementById('password').value;
  const strengthDiv = document.getElementById('passwordStrength');
  const strengthFill = document.getElementById('strengthFill');
  const strengthText = document.getElementById('strengthText');
  
  if (password.length === 0) {
    if (strengthDiv) strengthDiv.style.display = 'none';
    return;
  }
  
  if (strengthDiv) strengthDiv.style.display = 'flex';
  
  // Check requirements
  const hasLength = password.length >= 8;
  const hasUpper = /[A-Z]/.test(password);
  const hasNumber = /[0-9]/.test(password);
  const hasSymbol = /[!@#$%^&*(),.?":{}|<>]/.test(password);
  
  // Update requirement indicators
  const req1 = document.getElementById('req1');
  const req2 = document.getElementById('req2');
  const req3 = document.getElementById('req3');
  
  if (req1) {
    req1.textContent = hasLength ? '✓' : '✗';
    req1.style.color = hasLength ? 'var(--success)' : 'var(--danger)';
  }
  
  if (req2) {
    req2.textContent = hasUpper ? '✓' : '✗';
    req2.style.color = hasUpper ? 'var(--success)' : 'var(--danger)';
  }
  
  if (req3) {
    req3.textContent = (hasNumber || hasSymbol) ? '✓' : '✗';
    req3.style.color = (hasNumber || hasSymbol) ? 'var(--success)' : 'var(--danger)';
  }
  
  // Calculate strength
  let strength = 0;
  if (hasLength) strength++;
  if (hasUpper) strength++;
  if (hasNumber || hasSymbol) strength++;
  
  // Update strength display
  if (strengthFill) {
    strengthFill.classList.remove('weak', 'fair', 'good', 'strong');
    if (strength === 1) {
      strengthFill.classList.add('weak');
      if (strengthText) strengthText.textContent = 'Weak';
    } else if (strength === 2) {
      strengthFill.classList.add('fair');
      if (strengthText) strengthText.textContent = 'Fair';
    } else if (strength === 3 && password.length < 12) {
      strengthFill.classList.add('good');
      if (strengthText) strengthText.textContent = 'Good';
    } else if (strength === 3) {
      strengthFill.classList.add('strong');
      if (strengthText) strengthText.textContent = 'Strong';
    }
  }
};

// Toggle password visibility
window.togglePassword = function() {
  const passwordInput = document.getElementById('password');
  if (passwordInput) {
    const type = passwordInput.type === 'password' ? 'text' : 'password';
    passwordInput.type = type;
  }
};

// Toggle confirm password visibility
window.toggleConfirmPassword = function() {
  const confirmPasswordInput = document.getElementById('confirmPassword');
  if (confirmPasswordInput) {
    const type = confirmPasswordInput.type === 'password' ? 'text' : 'password';
    confirmPasswordInput.type = type;
  }
};

// Handle signup form submission
window.handleSignup = async (event) => {
  event.preventDefault();
  
  const fullName = document.getElementById('fullName').value.trim();
  const email = document.getElementById('email').value.trim();
  const password = document.getElementById('password').value;
  const confirmPassword = document.getElementById('confirmPassword').value;
  const termsChecked = document.getElementById('terms').checked;
  const signupForm = document.getElementById('signupForm');
  const signupBtn = signupForm.querySelector('button[type="submit"]');
  
  // Validation
  if (!fullName) {
    showError('Please enter your full name');
    return;
  }
  
  if (!email) {
    showError('Please enter an email address');
    return;
  }
  
  if (!password) {
    showError('Please enter a password');
    return;
  }
  
  if (!validatePasswordStrength(password)) {
    showError('Password must be at least 8 characters with uppercase letter and number/symbol');
    return;
  }
  
  if (password !== confirmPassword) {
    showError('Passwords do not match');
    return;
  }
  
  if (!termsChecked) {
    showError('Please agree to the Terms of Service and Privacy Policy');
    return;
  }

  try {
    signupBtn.disabled = true;
    signupBtn.innerHTML = '<span class="spinner"></span>';
    
    console.log('Creating user with email:', email);
    
    // Create user account
    const userCredential = await createUserWithEmailAndPassword(auth, email, password);
    const uid = userCredential.user.uid;
    
    console.log('User created:', uid);
    
    // Update user profile with full name
    try {
      await updateProfile(userCredential.user, {
        displayName: fullName
      });
      console.log('Profile updated');
    } catch (profileError) {
      console.warn('Profile update failed (non-critical):', profileError);
    }
    
    // Create user document in Firestore
    try {
      await setDoc(doc(db, 'users', uid), {
        fullName,
        email,
        plan: 'trial',
        trialStart: new Date().toISOString(),
        billCredits: 20,
        trialDays: 3,
        createdAt: new Date().toISOString()
      });
      console.log('Firestore document created');
    } catch (firestoreError) {
      console.warn('Firestore write failed (non-critical):', firestoreError);
      // Continue anyway - user account was created successfully
    }
    
    showSuccess('Account created successfully! Redirecting to login...');
    
    setTimeout(() => {
      console.log("REDIRECT REASON: User successfully signed up, redirecting to login page to sign in.");
      window.location.href = 'login.html';
    }, 1500);
  } catch (error) {
    console.error('Signup error:', error.code, error.message);
    
    signupBtn.disabled = false;
    signupBtn.innerHTML = '<span>Create Account</span>';
    
    let errorMessage = 'Signup failed. Please try again.';
    if (error.code === 'auth/email-already-in-use') {
      errorMessage = 'Email is already registered. Please use a different email or sign in.';
    } else if (error.code === 'auth/invalid-email') {
      errorMessage = 'Invalid email address.';
    } else if (error.code === 'auth/weak-password') {
      errorMessage = 'Password is too weak. Use at least 8 characters with uppercase and numbers.';
    } else if (error.code === 'auth/operation-not-allowed') {
      errorMessage = 'Account creation is currently disabled.';
    } else if (error.code === 'auth/network-request-failed') {
      errorMessage = 'Network error. Please check your connection and try again.';
    }
    showError(errorMessage);
  }
};

// Handle Google signup
window.handleGoogleSignup = async function() {
  const googleBtn = document.querySelector('.btn-google');
  const provider = new GoogleAuthProvider();

  try {
    googleBtn.disabled = true;
    googleBtn.innerHTML = '<span class="btn-google-icon">⏳</span><span>Signing up...</span>';
    
    const userCredential = await signInWithPopup(auth, provider);
    const uid = userCredential.user.uid;
    
    // Create user document in Firestore
    try {
      const userRef = doc(db, 'users', uid);
      const docSnap = await getDoc(userRef);
      
      if (!docSnap.exists()) {
        await setDoc(userRef, {
          fullName: userCredential.user.displayName || 'User',
          email: userCredential.user.email,
          plan: "trial",
          subscriptionStatus: "trial",
          billCredits: 20,
          remainingCredits: 20,
          creditsRemaining: 20,
          trialDays: 3,
          createdAt: serverTimestamp(),
          googleAuth: true
        });
      }
    } catch (firestoreError) {
      console.error(firestoreError);
      console.error(firestoreError.code);
      console.error(firestoreError.message);
      console.error(firestoreError.stack);
      showError(`Google signup failed: ${firestoreError.message || firestoreError}`);
      throw firestoreError;
    }
    
    showSuccess('Account created successfully! Redirecting...');
    
    setTimeout(() => {
      window.location.href = 'index.html';
    }, 1500);
  } catch (error) {
    console.error(error);
    console.error(error.code);
    console.error(error.message);
    console.error(error.stack);
    googleBtn.disabled = false;
    googleBtn.innerHTML = '<span class="btn-google-icon">🔐</span><span>Google</span>';
    
    if (error.code !== 'auth/popup-closed-by-user') {
      showError("Google signup failed: " + (error.message || error));
    }
  }
};

// Setup event listeners after DOM is loaded
document.addEventListener('DOMContentLoaded', function() {
  const passwordInput = document.getElementById('password');
  const confirmPassword = document.getElementById('confirmPassword');
  
  if (passwordInput) {
    passwordInput.addEventListener('change', function() {
      if (confirmPassword && confirmPassword.value && this.value !== confirmPassword.value) {
        confirmPassword.classList.add('error');
      } else if (confirmPassword) {
        confirmPassword.classList.remove('error');
      }
    });
  }
  
  if (confirmPassword) {
    confirmPassword.addEventListener('input', function() {
      const password = document.getElementById('password');
      if (this.value && password && password.value !== this.value) {
        this.classList.add('error');
      } else {
        this.classList.remove('error');
      }
    });
  }
});