// Firebase SDK
import { initializeApp } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-app.js";
import { getAuth, connectAuthEmulator } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js";
import { getFirestore, connectFirestoreEmulator } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-firestore.js";
import { getStorage } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-storage.js";
import { getFunctions, connectFunctionsEmulator } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-functions.js";

const firebaseConfig = {
  apiKey: "AIzaSyDFmOeKFZeyPvyG-666_cWRCbkMVpZ67LU",
  authDomain: "billminder-saas.firebaseapp.com",
  projectId: "billminder-saas",
  storageBucket: "billminder-saas.firebasestorage.app",
  messagingSenderId: "38716835590",
  appId: "1:38716835590:web:3f240fe535f5ef23dd0087",
  measurementId: "G-5135YPHWT5"
};

const app = initializeApp(firebaseConfig);

export const auth = getAuth(app);
export const db = getFirestore(app);
export const storage = getStorage(app);
export const functions = getFunctions(app);

// Set to true ONLY when you intentionally want to test against local emulators.
// false = always use real production Firebase (data persists across refreshes/restarts).
const USE_EMULATOR = false;

// Use local emulators if running on localhost AND explicitly enabled above
if (USE_EMULATOR && (window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1")) {
  console.log("Running on localhost. Connecting to Firebase Emulators...");
  connectAuthEmulator(auth, "http://127.0.0.1:9099");
  connectFirestoreEmulator(db, "127.0.0.1", 8080);
  connectFunctionsEmulator(functions, "127.0.0.1", 5001);
}