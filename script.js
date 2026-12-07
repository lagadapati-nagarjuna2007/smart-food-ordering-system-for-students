document.addEventListener('DOMContentLoaded', () => {

    // ── DOM REFERENCES ──
    const loginForm   = document.getElementById('login-form');
    const signupForm  = document.getElementById('signup-form');
    const forgotForm  = document.getElementById('forgot-form');
    const otpForm     = document.getElementById('otp-form');
    const resetForm   = document.getElementById('reset-form');
    const regForm     = document.getElementById('reg-number-form');

    const loginAlert  = document.getElementById('login-alert');
    const signupAlert = document.getElementById('signup-alert');
    const forgotAlert = document.getElementById('forgot-alert');
    const otpAlert    = document.getElementById('otp-alert');
    const resetAlert  = document.getElementById('reset-alert');
    const regAlert    = document.getElementById('reg-alert');

    const SERVER = window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1'
        ? 'http://localhost:3000'
        : 'https://smart-food-ordering-system-for-students-sm2n.onrender.com';

    // Wake up Render server on page load (prevents cold-start delay on login)
    fetch(SERVER + '/api/config').catch(() => {});

    // Tracks the email used for forgot-password flow
    let forgotEmail = '';

    // ── HELPERS ──
    function showAlert(el, msg, type) {
        el.textContent = msg;
        el.className = 'alert-box alert-' + type;
        if (type === 'error') {
            const activeForm = document.querySelector('.auth-form.active-form');
            const firstErr = activeForm ? activeForm.querySelector('.input-error') : null;
            if (firstErr) firstErr.focus();
        }
    }
    function hideAlert(el) { el.className = 'alert-box'; }
    function showForm(form) {
        [loginForm, signupForm, forgotForm, otpForm, resetForm, regForm].forEach(f => f.classList.remove('active-form'));
        form.classList.add('active-form');
        const firstInput = form.querySelector('input:not([disabled])');
        if (firstInput) firstInput.focus();
    }

    // Gmail-only validator
    function isGmail(email) {
        return email.toLowerCase().endsWith('@gmail.com');
    }

    // ── FORM SWITCHING ──
    document.getElementById('show-signup').addEventListener('click', e => { e.preventDefault(); showForm(signupForm); hideAlert(loginAlert); hideAlert(signupAlert); });
    document.getElementById('show-login').addEventListener('click',  e => { e.preventDefault(); showForm(loginForm);  hideAlert(loginAlert); hideAlert(signupAlert); });
    document.getElementById('show-forgot').addEventListener('click', e => { e.preventDefault(); showForm(forgotForm); hideAlert(forgotAlert); });
    document.getElementById('back-to-login').addEventListener('click',  e => { e.preventDefault(); showForm(loginForm); });
    document.getElementById('back-to-forgot').addEventListener('click', e => { e.preventDefault(); showForm(forgotForm); hideAlert(forgotAlert); });
    document.getElementById('back-to-otp').addEventListener('click',    e => { e.preventDefault(); showForm(otpForm); hideAlert(otpAlert); });

    // Clear error on input
    document.querySelectorAll('input').forEach(input => {
        input.addEventListener('input', function() { this.classList.remove('input-error'); });
    });

    // ── OTP BOX BEHAVIOUR ──
    const otpInputs = document.querySelectorAll('.otp-input');
    otpInputs.forEach((box, idx) => {
        box.addEventListener('input', function() {
            this.value = this.value.replace(/\D/g, ''); // digits only
            if (this.value) {
                this.classList.add('filled');
                if (idx < otpInputs.length - 1) otpInputs[idx + 1].focus();
            } else {
                this.classList.remove('filled');
            }
        });
        box.addEventListener('keydown', function(e) {
            if (e.key === 'Backspace' && !this.value && idx > 0) {
                otpInputs[idx - 1].value = '';
                otpInputs[idx - 1].classList.remove('filled');
                otpInputs[idx - 1].focus();
            }
        });
        box.addEventListener('paste', function(e) {
            e.preventDefault();
            const pasted = e.clipboardData.getData('text').replace(/\D/g, '').slice(0, 6);
            pasted.split('').forEach((ch, i) => {
                if (otpInputs[i]) {
                    otpInputs[i].value = ch;
                    otpInputs[i].classList.add('filled');
                }
            });
            otpInputs[Math.min(pasted.length, 5)].focus();
        });
    });

    function getOtpValue() {
        return [...otpInputs].map(b => b.value).join('');
    }
    function clearOtpBoxes() {
        otpInputs.forEach(b => { b.value = ''; b.classList.remove('filled', 'otp-error'); });
        otpInputs[0].focus();
    }
    function shakeOtpBoxes() {
        otpInputs.forEach(b => b.classList.add('otp-error'));
        setTimeout(() => otpInputs.forEach(b => b.classList.remove('otp-error')), 600);
    }

    // ══════════════════════════════════════════
    // 1. SIGNUP
    // ══════════════════════════════════════════
    signupForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        hideAlert(signupAlert);

        const name            = document.getElementById('signup-name');
        const email           = document.getElementById('signup-email');
        const password        = document.getElementById('signup-password');
        const confirmPassword = document.getElementById('signup-confirm-password');

        let hasError = false;
        [name, email, password, confirmPassword].forEach(input => {
            if (!input.value.trim()) { input.classList.add('input-error'); hasError = true; }
        });
        if (hasError) { showAlert(signupAlert, 'Please fill in all fields.', 'error'); return; }

        // Gmail-only check
        if (!isGmail(email.value.trim())) {
            email.classList.add('input-error');
            showAlert(signupAlert, 'Only Gmail addresses (@gmail.com) are allowed.', 'error');
            return;
        }
        if (password.value !== confirmPassword.value) {
            password.classList.add('input-error'); confirmPassword.classList.add('input-error');
            showAlert(signupAlert, 'Passwords do not match!', 'error'); return;
        }

        const userData = { name: name.value.trim(), email: email.value.trim().toLowerCase(), password: password.value };
        try {
            const res  = await fetch(SERVER + '/api/signup', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(userData)
            });
            const data = await res.json();
            if (!res.ok) { showAlert(signupAlert, data.message || 'Signup failed.', 'error'); return; }
        } catch (err) {
            showAlert(signupAlert, 'Server error. Please try again in a moment.', 'error');
            return;
        }

        signupForm.reset();
        showForm(loginForm);
        document.getElementById('login-email').value = userData.email;
        showAlert(loginAlert, 'Registration successful! Please log in.', 'success');
    });

    // ══════════════════════════════════════════
    // 2. LOGIN (with attempt limiter & lockout)
    // ══════════════════════════════════════════

    let lockoutTimer = null; // reference to countdown interval

    function startLockoutCountdown(lockedUntil) {
        const loginBtn = loginForm.querySelector('.btn-submit');
        const emailInput = document.getElementById('login-email');
        const passInput  = document.getElementById('login-password');

        // Disable form inputs during lockout
        loginBtn.disabled = true;
        emailInput.disabled = true;
        passInput.disabled = true;

        // Clear any existing timer
        if (lockoutTimer) clearInterval(lockoutTimer);

        lockoutTimer = setInterval(() => {
            const now = Date.now();
            const remaining = lockedUntil - now;

            if (remaining <= 0) {
                // Lockout expired — re-enable the form
                clearInterval(lockoutTimer);
                lockoutTimer = null;
                loginBtn.disabled = false;
                loginBtn.textContent = 'Login';
                emailInput.disabled = false;
                passInput.disabled = false;
                passInput.value = '';
                hideAlert(loginAlert);
                showAlert(loginAlert, 'You can try logging in again now.', 'success');
                return;
            }

            const mins = Math.floor(remaining / 60000);
            const secs = Math.floor((remaining % 60000) / 1000);
            const timeStr = `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
            loginBtn.textContent = `🔒 Locked (${timeStr})`;
            showAlert(loginAlert, `⛔ Account locked! Too many wrong attempts. Try again in ${timeStr}`, 'error');
        }, 1000);
    }

    loginForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        hideAlert(loginAlert);

        const email    = document.getElementById('login-email');
        const password = document.getElementById('login-password');

        // If still locked out, prevent submit
        if (lockoutTimer) return;

        let hasError = false;
        [email, password].forEach(input => {
            if (!input.value.trim()) { input.classList.add('input-error'); hasError = true; }
        });
        if (hasError) { showAlert(loginAlert, 'Please enter your email and password.', 'error'); return; }

        if (!isGmail(email.value.trim())) {
            email.classList.add('input-error');
            showAlert(loginAlert, 'Only Gmail accounts are accepted.', 'error');
            return;
        }

        try {
            const res  = await fetch(SERVER + '/api/login', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ email: email.value.trim(), password: password.value })
            });
            const data = await res.json();

            if (res.ok && data.token) {
                localStorage.setItem('canteenToken', data.token);
                localStorage.setItem('canteenUser', JSON.stringify({ email: data.email, name: data.name || '' }));
                if (data.studentRegNum) {
                    localStorage.setItem('studentRegNum', JSON.stringify(data.studentRegNum));
                }
                showForm(regForm);
            } else if (res.status === 429 && data.locked) {
                // Account is locked — start countdown
                email.classList.add('input-error');
                password.classList.add('input-error');
                startLockoutCountdown(data.lockedUntil);
            } else {
                // Wrong password but still has attempts
                email.classList.add('input-error');
                password.classList.add('input-error');

                let alertMsg = data.message || 'Invalid email or password.';
                if (data.remainingAttempts !== undefined && data.remainingAttempts > 0) {
                    alertMsg = `⚠️ Wrong password! Only ${data.remainingAttempts} attempt${data.remainingAttempts > 1 ? 's' : ''} remaining before lockout.`;
                }
                showAlert(loginAlert, alertMsg, 'error');
            }
        } catch (err) {
            email.classList.add('input-error'); password.classList.add('input-error');
            showAlert(loginAlert, 'Server is starting up. Please try again in 30 seconds.', 'error');
        }
    });

    // ══════════════════════════════════════════
    // 3. FORGOT PASSWORD — send OTP
    // ══════════════════════════════════════════
    forgotForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        hideAlert(forgotAlert);

        const emailInput = document.getElementById('forgot-email');
        const email      = emailInput.value.trim();

        if (!email) { emailInput.classList.add('input-error'); showAlert(forgotAlert, 'Please enter your email.', 'error'); return; }
        if (!isGmail(email)) { emailInput.classList.add('input-error'); showAlert(forgotAlert, 'Only Gmail addresses are accepted.', 'error'); return; }

        const btn = forgotForm.querySelector('.btn-submit');
        btn.textContent = 'Sending OTP...';
        btn.disabled = true;

        try {
            const res  = await fetch(SERVER + '/api/forgot-password', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ email })
            });
            const data = await res.json();
            if (res.ok) {
                forgotEmail = email;
                document.getElementById('otp-subtitle').textContent =
                    'A 6-digit OTP was sent to ' + email + '. It expires in 10 minutes.';
                clearOtpBoxes();
                hideAlert(otpAlert);
                showForm(otpForm);
            } else {
                showAlert(forgotAlert, data.message || 'Failed to send OTP.', 'error');
            }
        } catch (err) {
            showAlert(forgotAlert, 'Server error. Make sure Node.js is running.', 'error');
        }

        btn.textContent = 'Send OTP';
        btn.disabled = false;
    });

    // ══════════════════════════════════════════
    // 4. OTP VERIFICATION
    // ══════════════════════════════════════════
    otpForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        hideAlert(otpAlert);

        const otp = getOtpValue();
        if (otp.length < 6) {
            shakeOtpBoxes();
            showAlert(otpAlert, 'Please enter all 6 digits.', 'error');
            return;
        }

        const btn = otpForm.querySelector('.btn-submit');
        btn.textContent = 'Verifying...';
        btn.disabled = true;

        try {
            const res  = await fetch(SERVER + '/api/verify-otp', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ email: forgotEmail, otp })
            });
            const data = await res.json();
            if (res.ok) {
                hideAlert(resetAlert);
                document.getElementById('reset-password').value         = '';
                document.getElementById('reset-confirm-password').value = '';
                showForm(resetForm);
            } else {
                shakeOtpBoxes();
                clearOtpBoxes();
                showAlert(otpAlert, data.message || 'Invalid or expired OTP.', 'error');
            }
        } catch (err) {
            showAlert(otpAlert, 'Server error. Make sure Node.js is running.', 'error');
        }

        btn.textContent = 'Verify OTP';
        btn.disabled = false;
    });

    // Resend OTP
    document.getElementById('resend-otp').addEventListener('click', async (e) => {
        e.preventDefault();
        if (!forgotEmail) { showForm(forgotForm); return; }
        hideAlert(otpAlert);
        showAlert(otpAlert, 'Resending OTP...', 'success');
        try {
            const res  = await fetch(SERVER + '/api/forgot-password', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ email: forgotEmail })
            });
            const data = await res.json();
            if (res.ok) {
                clearOtpBoxes();
                showAlert(otpAlert, 'New OTP sent to ' + forgotEmail, 'success');
            } else {
                showAlert(otpAlert, data.message || 'Could not resend OTP.', 'error');
            }
        } catch (err) {
            showAlert(otpAlert, 'Server error.', 'error');
        }
    });

    // ══════════════════════════════════════════
    // 5. RESET PASSWORD
    // ══════════════════════════════════════════
    resetForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        hideAlert(resetAlert);

        const newPass     = document.getElementById('reset-password');
        const confirmPass = document.getElementById('reset-confirm-password');

        if (!newPass.value || !confirmPass.value) {
            showAlert(resetAlert, 'Please fill in both fields.', 'error'); return;
        }
        if (newPass.value.length < 6) {
            newPass.classList.add('input-error');
            showAlert(resetAlert, 'Password must be at least 6 characters.', 'error'); return;
        }
        if (newPass.value !== confirmPass.value) {
            newPass.classList.add('input-error'); confirmPass.classList.add('input-error');
            showAlert(resetAlert, 'Passwords do not match!', 'error'); return;
        }

        const btn = resetForm.querySelector('.btn-submit');
        btn.textContent = 'Resetting...';
        btn.disabled = true;

        try {
            const res  = await fetch(SERVER + '/api/reset-password', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ email: forgotEmail, password: newPass.value })
            });
            const data = await res.json();
            if (res.ok) {
                forgotEmail = '';
                showForm(loginForm);
                showAlert(loginAlert, '✅ Password reset successful! Please log in with your new password.', 'success');
            } else {
                showAlert(resetAlert, data.message || 'Reset failed. Please try again.', 'error');
            }
        } catch (err) {
            showAlert(resetAlert, 'Server error. Make sure Node.js is running.', 'error');
        }

        btn.textContent = 'Reset Password';
        btn.disabled = false;
    });

    // ══════════════════════════════════════════
    // 6. REGISTRATION NUMBER
    // ══════════════════════════════════════════
    regForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        hideAlert(regAlert);

        const regInput = document.getElementById('student-reg-num');
        const regNum   = regInput.value.trim();
        if (regNum.length !== 10) {
            regInput.classList.add('input-error');
            showAlert(regAlert, 'Registration number must be exactly 10 characters.', 'error'); return;
        }
        const token = localStorage.getItem('canteenToken');
        if (!token) {
            showAlert(regAlert, 'Session expired. Please log in again.', 'error');
            showForm(loginForm);
            return;
        }
        try {
            const res = await fetch(SERVER + '/api/verify-id', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': 'Bearer ' + token
                },
                body: JSON.stringify({ studentRegNum: regNum })
            });
            if (res.status === 401) {
                localStorage.removeItem('canteenToken');
                showAlert(loginAlert, 'Session expired. Please log in again.', 'error');
                showForm(loginForm);
                return;
            }
            if (!res.ok) {
                const errData = await res.json().catch(() => ({}));
                showAlert(regAlert, errData.message || 'Verification failed.', 'error');
                return;
            }
        } catch (err) {
            showAlert(regAlert, 'Server error. Please try again.', 'error');
            return;
        }

        localStorage.setItem('studentRegNum', JSON.stringify(regNum));
        showAlert(regAlert, 'Identity verified! Redirecting...', 'success');
        setTimeout(() => { window.location.href = 'menu.html'; }, 1500);
    });

    // ══════════════════════════════════════════
    // 7. GOOGLE SIGN-IN
    // ══════════════════════════════════════════

    // Triggered by Google SDK after user picks account
    window.handleGoogleCredential = async function(response) {
        try {
            const res  = await fetch(SERVER + '/api/google-auth', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ credential: response.credential })
            });
            const data = await res.json();
            if (res.ok && data.token) {
                localStorage.setItem('canteenToken', data.token);
                localStorage.setItem('canteenUser', JSON.stringify({ email: data.email, name: data.name }));
                if (data.studentRegNum) {
                    localStorage.setItem('studentRegNum', JSON.stringify(data.studentRegNum));
                }
                showForm(regForm);
            } else {
                showAlert(loginAlert, data.message || 'Google sign-in failed.', 'error');
                showForm(loginForm);
            }
        } catch (err) {
            showAlert(loginAlert, 'Server error during Google sign-in.', 'error');
            showForm(loginForm);
        }
    };

    // Initialize Google Sign-In programmatically
    async function initGoogleSignIn() {
        try {
            const res = await fetch(SERVER + '/api/config');
            if (!res.ok) throw new Error('Failed to fetch Google config');
            const config = await res.json();

            if (config.googleClientId && typeof google !== 'undefined' && google.accounts) {
                google.accounts.id.initialize({
                    client_id: config.googleClientId,
                    callback: window.handleGoogleCredential
                });

                const signupBtn = document.getElementById('google-signup-btn');
                if (signupBtn) {
                    signupBtn.classList.remove('google-btn'); // Remove local styling so the iframe renders cleanly
                    google.accounts.id.renderButton(signupBtn, {
                        theme: 'outline',
                        size: 'large',
                        width: 360,
                        text: 'signup_with',
                        shape: 'rectangular'
                    });
                }

                const loginBtn = document.getElementById('google-login-btn');
                if (loginBtn) {
                    loginBtn.classList.remove('google-btn'); // Remove local styling so the iframe renders cleanly
                    google.accounts.id.renderButton(loginBtn, {
                        theme: 'outline',
                        size: 'large',
                        width: 360,
                        text: 'signin_with',
                        shape: 'rectangular'
                    });
                }
            }
        } catch (err) {
            console.error('Google Sign-In initialization failed:', err);
        }
    }

    // Call Google Sign-In initialization
    initGoogleSignIn();

});