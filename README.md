<<<<<<< HEAD
# BillMinder SaaS Upgrade

This workspace now includes a modern SaaS-ready BillMinder application with:

- Firebase Authentication (Email / Google / GitHub)
- Firebase Firestore billing data storage
- Stripe subscription checkout integration
- Trial, credit tracking, plan management, and admin dashboard
- Protected routes and secure Firestore rules
- Responsive SaaS UI with pricing page, login, signup, dashboard, and admin pages

## Setup

1. Install Firebase CLI

   ```powershell
   npm install -g firebase-tools
   ```

2. Initialize your Firebase project

   ```powershell
   firebase login
   firebase init
   ```

   Enable `Hosting`, `Firestore`, and `Functions`.

3. Configure `firebase-config.js`

   Replace the placeholder values in `firebase-config.js` with your own Firebase project values.

4. Configure Stripe environment variables for Cloud Functions

   ```powershell
   firebase functions:config:set stripe.secret="sk_test_..." \ 
     stripe.publishable="pk_test_..." \ 
     stripe.price_starter="price_xxx" \ 
     stripe.price_professional="price_yyy" \ 
     stripe.price_business="price_zzz" \ 
     stripe.success_url="https://YOUR_DOMAIN/?session_id={CHECKOUT_SESSION_ID}" \ 
     stripe.cancel_url="https://YOUR_DOMAIN/?canceled=true" \ 
     stripe.webhook_secret="whsec_..."
   ```

5. Install functions dependencies

   ```powershell
   cd functions
   npm install
   cd ..
   ```

6. Deploy

   ```powershell
   firebase deploy --only hosting,firestore,functions
   ```

## Important Notes

- Use Firebase Authentication console to enable:
  - Email/Password
  - Google provider
  - GitHub provider

- Use Stripe Dashboard to create the three plan price IDs and add them to your Firebase Functions config.

- Firestore security rules are defined in `firestore.rules`.

- The app uses Firestore collections:
  - `users/`
  - `users/{uid}/bills/`
  - `bill_scans/`
  - `payments/`
  - `subscriptions/`

- Admin users are marked using `users/{uid}.isAdmin`.

## Deployment URLs

- Landing / Public UI: `/`
- Login: `/login`
- Signup: `/signup`
- Pricing: `/pricing`
- Dashboard: `/dashboard` (protected)
- Admin: `/admin` (admin-only)

## Local Development

You can also serve locally using:

```powershell
firebase serve --only hosting,functions
```

If you prefer, use `firebase emulators:start --only firestore,functions,hosting` for local emulator testing.
=======
# BillMinder
>>>>>>> c858314bdcb635cba88a5f50d1cab190bb652307
