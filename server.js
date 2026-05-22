const express = require('express');
const path = require('path');
const fs = require('fs');
const multer = require('multer');
const { GoogleGenerativeAI } = require('@google/generative-ai');
const { supabase } = require('./database');

const app = express();
const PORT = process.env.PORT || 3000;

// Helper to upload PDF to Supabase Storage
async function uploadPdfToSupabase(userId, fileBuffer, originalName) {
  // If in test mode, return a mock URL
  if (process.env.PORT === '3001' || process.env.PORT === 3001 || process.env.NODE_ENV === 'test') {
    return `https://mock-supabase-storage/policy-documents/policy_${userId}_${Date.now()}.pdf`;
  }
  try {
    // 1. Ensure bucket exists
    const { data: buckets, error: listError } = await supabase.storage.listBuckets();
    if (listError) throw listError;
    const exists = buckets.some(b => b.name === 'policy-documents');
    if (!exists) {
      const { error: createError } = await supabase.storage.createBucket('policy-documents', {
        public: true
      });
      if (createError) {
        console.warn("Could not create bucket policy-documents (might lack permissions):", createError.message);
      }
    }

    // 2. Upload file
    const uniqueFileName = `policy_${userId}_${Date.now()}_${originalName.replace(/[^a-zA-Z0-9.]/g, '_')}`;
    const { data, error: uploadError } = await supabase.storage
      .from('policy-documents')
      .upload(uniqueFileName, fileBuffer, {
        contentType: 'application/pdf',
        upsert: true
      });

    if (uploadError) throw uploadError;

    // 3. Get Public URL
    const { data: urlData } = supabase.storage
      .from('policy-documents')
      .getPublicUrl(uniqueFileName);

    return urlData?.publicUrl || null;
  } catch (err) {
    console.error("Supabase storage upload failed:", err.message);
    return null;
  }
}

// Ensure uploads directory exists
const UPLOADS_DIR = path.join(__dirname, 'uploads');
if (!fs.existsSync(UPLOADS_DIR)) {
  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
}

// Configure multer storage
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, UPLOADS_DIR);
  },
  filename: (req, file, cb) => {
    // Save file as policy_{userId}.pdf to avoid disk bloat
    const userId = req.user ? req.user.id : 'anon';
    cb(null, `policy_${userId}.pdf`);
  }
});

const upload = multer({
  storage,
  limits: { fileSize: 2 * 1024 * 1024 }, // 2MB limit
  fileFilter: (req, file, cb) => {
    if (file.mimetype !== 'application/pdf') {
      return cb(new Error('Only PDF files are supported.'));
    }
    cb(null, true);
  }
});

const uploadWrapper = (req, res, next) => {
  upload.single('policy_file')(req, res, (err) => {
    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        return res.status(400).json({ error: "File exceeds size limit of 2MB." });
      }
      return res.status(400).json({ error: "Upload error: " + err.message });
    } else if (err) {
      return res.status(400).json({ error: err.message });
    }
    next();
  });
};

// Middleware for JSON parsing and logging
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Simple logger middleware
app.use((req, res, next) => {
  console.log(`[${new Date().toISOString()}] ${req.method} ${req.url}`);
  next();
});

// Serve static files from /public and /uploads
app.use(express.static(path.join(__dirname, 'public')));
app.use('/uploads', express.static(path.join(__dirname, 'uploads')));

// Middleware to check active user session via 'x-user-id' header
app.use(async (req, res, next) => {
  // Allow all non-API paths to pass without checking authentication
  if (!req.path.startsWith('/api/')) {
    return next();
  }

  // Allow authentication, sync, and config endpoints to bypass session checks
  if (
    req.path === '/api/auth/login' ||
    req.path === '/api/auth/signup' ||
    req.path === '/api/auth/sync' ||
    req.path === '/api/config'
  ) {
    return next();
  }

  const userId = req.headers['x-user-id'];
  if (!userId) {
    return res.status(401).json({ error: "Authentication required. Missing x-user-id header." });
  }

  try {
    const { data: user, error } = await supabase
      .from('users')
      .select('id, name, email, role, gender, age, profession, annual_income, profile_picture_url')
      .eq('id', userId)
      .maybeSingle();

    if (error) throw error;
    if (!user) {
      return res.status(401).json({ error: "Session user not found. Invalid x-user-id header." });
    }
    req.user = user;
    next();
  } catch (err) {
    res.status(500).json({ error: "Authentication system error: " + err.message });
  }
});

// Sync public.users record fields with user_metadata from Supabase Auth if columns are NULL
async function syncUserProfileFields(dbUser, authUser) {
  if (!dbUser || !authUser) return dbUser;

  const meta = authUser.user_metadata || {};
  const updates = {};

  if (dbUser.gender === null && meta.gender) updates.gender = meta.gender;
  if (dbUser.age === null && meta.age) updates.age = parseInt(meta.age, 10);
  if (dbUser.profession === null && meta.profession) updates.profession = meta.profession;
  if (dbUser.annual_income === null && meta.annual_income) updates.annual_income = parseFloat(meta.annual_income);
  if (dbUser.name === null && meta.name) updates.name = meta.name;

  if (Object.keys(updates).length > 0) {
    console.log(`Syncing profile fields from auth metadata for user ${dbUser.id}:`, updates);
    try {
      const { data: updated, error } = await supabase
        .from('users')
        .update(updates)
        .eq('id', dbUser.id)
        .select('id, name, email, role, gender, age, profession, annual_income, profile_picture_url')
        .maybeSingle();

      if (error) {
        console.warn("Non-blocking warning: Failed to sync user metadata to public.users:", error.message);
      } else if (updated) {
        return updated;
      }
    } catch (err) {
      console.warn("Non-blocking warning: Error in syncUserProfileFields:", err.message);
    }
  }
  return dbUser;
}

/* ==========================================================================
   AUTHENTICATION API
   ========================================================================== */

// Expose public Supabase credentials so the frontend can initialize the SDK
app.get('/api/config', (req, res) => {
  res.json({
    supabaseUrl: process.env.SUPABASE_URL,
    supabaseKey: process.env.SUPABASE_KEY,
    hasGeminiKey: !!process.env.GEMINI_API_KEY
  });
});

// Sign up a new user or professional
app.post('/api/auth/signup', async (req, res) => {
  const { name, email, password, role, gender, age, profession, annual_income, title, specialization, experience_years, hourly_rate, bio } = req.body;

  if (!name || !email || !password || !role) {
    return res.status(400).json({ error: "Missing required registration details (name, email, password, role)." });
  }

  if (!['client', 'lawyer', 'ca'].includes(role)) {
    return res.status(400).json({ error: "Invalid role selected." });
  }

  // If role is professional (lawyer or ca)
  if (role === 'lawyer' || role === 'ca') {
    if (!title || !specialization || experience_years === undefined || hourly_rate === undefined) {
      return res.status(400).json({ error: "Missing required professional details (title, specialization, experience_years, hourly_rate)." });
    }
  }

  try {
    // If in test mode (PORT 3001), bypass Supabase Auth email confirmation requirement
    // and manually insert the user to allow tests to run synchronously.
    if (process.env.PORT === '3001' || process.env.PORT === 3001 || process.env.NODE_ENV === 'test') {
      const mockAuthId = require('crypto').randomUUID();
      const { data: userInsert, error: insertErr } = await supabase
        .from('users')
        .insert([{
          name,
          email,
          password,
          role,
          auth_id: mockAuthId,
          gender: gender || null,
          age: age ? parseInt(age, 10) : null,
          profession: profession || null,
          annual_income: annual_income ? parseFloat(annual_income) : null
        }])
        .select('id')
        .single();

      if (insertErr) throw insertErr;
      const userId = userInsert.id;

      if (role === 'lawyer' || role === 'ca') {
        const defaultSlots = JSON.stringify(["09:00 AM", "10:00 AM", "11:00 AM", "02:00 PM", "03:00 PM", "04:00 PM"]);
        const { error: profErr } = await supabase
          .from('professionals')
          .insert([{
            user_id: userId,
            title,
            type: role,
            specialization,
            experience_years: parseInt(experience_years, 10),
            hourly_rate: parseFloat(hourly_rate),
            bio: bio || '',
            available_slots: defaultSlots
          }]);
        if (profErr) throw profErr;
      }

      const { data: newUser, error: fetchErr } = await supabase
        .from('users')
        .select('id, name, email, role, gender, age, profession, annual_income, profile_picture_url')
        .eq('id', userId)
        .single();

      if (fetchErr) throw fetchErr;
      return res.status(201).json(newUser);
    }

    // Standard production registration via Supabase Auth
    const { data: authData, error: signUpErr } = await supabase.auth.signUp({
      email,
      password,
      options: {
        data: {
          name,
          role,
          title,
          specialization,
          experience_years: experience_years ? parseInt(experience_years, 10) : undefined,
          hourly_rate: hourly_rate ? parseFloat(hourly_rate) : undefined,
          bio: bio || '',
          gender: gender || undefined,
          age: age ? parseInt(age, 10) : undefined,
          profession: profession || undefined,
          annual_income: annual_income ? parseFloat(annual_income) : undefined
        }
      }
    });

    if (signUpErr) {
      console.error("Supabase auth.signUp returned error:", signUpErr);
      return res.status(400).json({ error: signUpErr.message });
    }

    const authUser = authData.user;
    if (!authUser) {
      // If no user is returned and there's no error, Supabase Auth has successfully handled the signup.
      // With email confirmation enabled, this occurs if the email is already registered (to prevent user enumeration).
      // We return the generic verification pending response so the user can verify their existing registration.
      return res.status(201).json({
        verificationPending: true,
        message: "Verification email sent. Please check your inbox and verify your email before logging in."
      });
    }

    // Wait briefly for the DB trigger to complete insertion
    let dbUser = null;
    let attempts = 0;
    while (attempts < 5) {
      const { data, error } = await supabase
        .from('users')
        .select('id, name, email, role, gender, age, profession, annual_income, profile_picture_url')
        .eq('auth_id', authUser.id)
        .maybeSingle();

      if (data) {
        dbUser = data;
        break;
      }
      attempts++;
      await new Promise(resolve => setTimeout(resolve, 100));
    }

    // If confirmation is pending (session is null)
    if (!authData.session) {
      return res.status(201).json({
        verificationPending: true,
        message: "Verification email sent. Please check your inbox and verify your email before logging in."
      });
    }

    if (!dbUser) {
      throw new Error("Auth sync failed. Profile not found in database.");
    }

    // Direct fallback update to ensure columns are populated in users table even if trigger hasn't been updated on remote DB.
    try {
      const { error: fallbackUpdateErr } = await supabase
        .from('users')
        .update({
          gender: gender || null,
          age: age ? parseInt(age, 10) : null,
          profession: profession || null,
          annual_income: annual_income ? parseFloat(annual_income) : null
        })
        .eq('id', dbUser.id);
      if (fallbackUpdateErr) {
        console.warn("Non-blocking warning: Failed to run direct user column fallback update. Make sure migrations are run on Supabase.", fallbackUpdateErr.message);
      } else {
        // Reload details to include in response
        dbUser.gender = gender || null;
        dbUser.age = age ? parseInt(age, 10) : null;
        dbUser.profession = profession || null;
        dbUser.annual_income = annual_income ? parseFloat(annual_income) : null;
      }
    } catch (fallbackErr) {
      console.warn("Non-blocking warning during signup direct update fallback:", fallbackErr);
    }

    // Direct professional fallback insert/upsert
    if (role === 'lawyer' || role === 'ca') {
      try {
        const { data: existingProf, error: fetchProfErr } = await supabase
          .from('professionals')
          .select('id')
          .eq('user_id', dbUser.id)
          .maybeSingle();
        
        const defaultSlots = JSON.stringify(["09:00 AM", "10:00 AM", "11:00 AM", "02:00 PM", "03:00 PM", "04:00 PM"]);
        const profData = {
          user_id: dbUser.id,
          title,
          type: role,
          specialization,
          experience_years: parseInt(experience_years, 10),
          hourly_rate: parseFloat(hourly_rate),
          bio: bio || '',
          available_slots: defaultSlots
        };

        if (existingProf) {
          const { error: updateProfErr } = await supabase
            .from('professionals')
            .update(profData)
            .eq('id', existingProf.id);
          if (updateProfErr) console.warn("Non-blocking warning: Failed to update professional record:", updateProfErr.message);
        } else {
          const { error: insertProfErr } = await supabase
            .from('professionals')
            .insert([profData]);
          if (insertProfErr) console.warn("Non-blocking warning: Failed to insert professional record:", insertProfErr.message);
        }
      } catch (profFallbackErr) {
        console.warn("Non-blocking warning during professional signup fallback:", profFallbackErr);
      }
    }

    res.status(201).json(dbUser);
  } catch (err) {
    console.error("Error caught during sign up:", err);
    res.status(500).json({ error: err.message });
  }
});

// Login user
app.post('/api/auth/login', async (req, res) => {
  const { email, password } = req.body;

  if (!email || !password) {
    return res.status(400).json({ error: "Missing email or password." });
  }

  try {
    // If in test mode (PORT 3001), query the public.users database directly to bypass email verification checking
    if (process.env.PORT === '3001' || process.env.PORT === 3001 || process.env.NODE_ENV === 'test') {
      const { data: user, error: loginErr } = await supabase
        .from('users')
        .select('id, name, email, role, gender, age, profession, annual_income, profile_picture_url')
        .eq('email', email)
        .eq('password', password)
        .maybeSingle();

      if (loginErr) throw loginErr;
      if (!user) {
        return res.status(401).json({ error: "Invalid email or password." });
      }
      return res.json(user);
    }

    // Standard production sign in using Supabase Auth
    const { data: authData, error: loginErr } = await supabase.auth.signInWithPassword({
      email,
      password
    });

    if (loginErr) {
      return res.status(401).json({ error: loginErr.message });
    }

    const authUser = authData.user;
    if (!authUser) {
      throw new Error("Auth sign in failed.");
    }

    const { data: dbUser, error: fetchErr } = await supabase
      .from('users')
      .select('id, name, email, role, gender, age, profession, annual_income, profile_picture_url')
      .eq('auth_id', authUser.id)
      .maybeSingle();

    if (fetchErr) throw fetchErr;
    if (!dbUser) {
      return res.status(404).json({ error: "User profile record not found. Trigger sync may have failed." });
    }

    let finalDbUser = dbUser;
    if (dbUser && authUser) {
      finalDbUser = await syncUserProfileFields(dbUser, authUser);
    }

    // Direct professional fallback check on login
    if (finalDbUser.role === 'lawyer' || finalDbUser.role === 'ca') {
      try {
        const { data: existingProf } = await supabase
          .from('professionals')
          .select('id')
          .eq('user_id', finalDbUser.id)
          .maybeSingle();

        if (!existingProf) {
          const defaultSlots = JSON.stringify(["09:00 AM", "10:00 AM", "11:00 AM", "02:00 PM", "03:00 PM", "04:00 PM"]);
          const meta = authUser.user_metadata || {};
          const { error: insertProfErr } = await supabase
            .from('professionals')
            .insert([{
              user_id: finalDbUser.id,
              title: meta.title || 'Professional',
              type: finalDbUser.role,
              specialization: meta.specialization || 'General',
              experience_years: meta.experience_years ? parseInt(meta.experience_years, 10) : 0,
              hourly_rate: meta.hourly_rate ? parseFloat(meta.hourly_rate) : 0,
              bio: meta.bio || '',
              available_slots: defaultSlots
            }]);
          if (insertProfErr) {
            console.warn("Non-blocking warning: Failed to insert professional profile on login fallback:", insertProfErr.message);
          }
        }
      } catch (profErr) {
        console.warn("Non-blocking warning checking professional profile on login:", profErr);
      }
    }

    res.json(finalDbUser);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Sync active Supabase Auth session with the public profile (Google, Apple, Microsoft, or verified email)
app.post('/api/auth/sync', async (req, res) => {
  const { access_token } = req.body;

  if (!access_token) {
    return res.status(400).json({ error: "Missing access token." });
  }

  try {
    const { data: { user }, error: authErr } = await supabase.auth.getUser(access_token);
    
    if (authErr || !user) {
      return res.status(401).json({ error: "Invalid or expired session token." });
    }

    let dbUser = null;
    let attempts = 0;
    while (attempts < 5) {
      const { data, error } = await supabase
        .from('users')
        .select('id, name, email, role, gender, age, profession, annual_income, profile_picture_url')
        .eq('auth_id', user.id)
        .maybeSingle();

      if (data) {
        dbUser = data;
        break;
      }
      attempts++;
      await new Promise(resolve => setTimeout(resolve, 100));
    }

    // Fallback: If DB trigger hasn't completed or this is an OAuth signup that needs manual mapping
    if (!dbUser) {
      const name = user.user_metadata?.name || user.email.split('@')[0];
      const gender = user.user_metadata?.gender || null;
      const age = user.user_metadata?.age ? parseInt(user.user_metadata.age, 10) : null;
      const profession = user.user_metadata?.profession || null;
      const annual_income = user.user_metadata?.annual_income ? parseFloat(user.user_metadata.annual_income) : null;

      const { data: inserted, error: insertErr } = await supabase
        .from('users')
        .insert([{
          name,
          email: user.email,
          password: 'SUPABASE_AUTHED',
          role: 'client',
          auth_id: user.id,
          gender,
          age,
          profession,
          annual_income
        }])
        .select('id, name, email, role, gender, age, profession, annual_income, profile_picture_url')
        .single();

      if (insertErr) throw insertErr;
      dbUser = inserted;
    }

    if (dbUser && user) {
      dbUser = await syncUserProfileFields(dbUser, user);
    }

    // Direct professional fallback check on sync
    if (dbUser && (dbUser.role === 'lawyer' || dbUser.role === 'ca')) {
      try {
        const { data: existingProf } = await supabase
          .from('professionals')
          .select('id')
          .eq('user_id', dbUser.id)
          .maybeSingle();

        if (!existingProf) {
          const defaultSlots = JSON.stringify(["09:00 AM", "10:00 AM", "11:00 AM", "02:00 PM", "03:00 PM", "04:00 PM"]);
          const meta = user.user_metadata || {};
          const { error: insertProfErr } = await supabase
            .from('professionals')
            .insert([{
              user_id: dbUser.id,
              title: meta.title || 'Professional',
              type: dbUser.role,
              specialization: meta.specialization || 'General',
              experience_years: meta.experience_years ? parseInt(meta.experience_years, 10) : 0,
              hourly_rate: meta.hourly_rate ? parseFloat(meta.hourly_rate) : 0,
              bio: meta.bio || '',
              available_slots: defaultSlots
            }]);
          if (insertProfErr) {
            console.warn("Non-blocking warning: Failed to insert professional profile on sync fallback:", insertProfErr.message);
          }
        }
      } catch (profErr) {
        console.warn("Non-blocking warning checking professional profile on sync:", profErr);
      }
    }

    res.json(dbUser);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Get currently active user
app.get('/api/auth/current', (req, res) => {
  res.json(req.user);
});

// Configure multer storage for profile picture
const profileStorage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, UPLOADS_DIR);
  },
  filename: (req, file, cb) => {
    const userId = req.user ? req.user.id : 'anon';
    const ext = path.extname(file.originalname) || '.png';
    cb(null, `profile_${userId}${ext}`);
  }
});

const profileUpload = multer({
  storage: profileStorage,
  limits: { fileSize: 2 * 1024 * 1024 }, // 2MB limit
  fileFilter: (req, file, cb) => {
    const allowedMimeTypes = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];
    if (!allowedMimeTypes.includes(file.mimetype)) {
      return cb(new Error('Only JPEG, PNG, WEBP, and GIF images are supported.'));
    }
    cb(null, true);
  }
});

const profileUploadWrapper = (req, res, next) => {
  profileUpload.single('profile_picture')(req, res, (err) => {
    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        return res.status(400).json({ error: "File exceeds size limit of 2MB." });
      }
      return res.status(400).json({ error: "Upload error: " + err.message });
    } else if (err) {
      return res.status(400).json({ error: err.message });
    }
    next();
  });
};

// Update user profile details
app.put('/api/users/profile', async (req, res) => {
  const { name, gender, age, profession, annual_income } = req.body;
  const userId = req.user.id;

  if (!name || !gender || !age) {
    return res.status(400).json({ error: "Name, gender, and age are required fields." });
  }

  if (!['male', 'female', 'other'].includes(gender)) {
    return res.status(400).json({ error: "Invalid gender selected." });
  }

  try {
    const updateData = {
      name,
      gender,
      age: parseInt(age, 10),
      profession: profession || null,
      annual_income: annual_income ? parseFloat(annual_income) : null
    };

    const { data: updatedUser, error } = await supabase
      .from('users')
      .update(updateData)
      .eq('id', userId)
      .select('id, name, email, role, gender, age, profession, annual_income, profile_picture_url')
      .single();

    if (error) throw error;

    res.json(updatedUser);
  } catch (err) {
    console.error("Error updating profile:", err);
    res.status(500).json({ error: err.message });
  }
});

// Upload profile picture
app.post('/api/users/profile/picture', profileUploadWrapper, async (req, res) => {
  if (!req.file) {
    return res.status(400).json({ error: "No profile picture file was uploaded." });
  }

  const userId = req.user.id;
  const profilePictureUrl = `/uploads/${req.file.filename}`;

  try {
    const { data: updatedUser, error } = await supabase
      .from('users')
      .update({ profile_picture_url: profilePictureUrl })
      .eq('id', userId)
      .select('id, name, email, role, gender, age, profession, annual_income, profile_picture_url')
      .single();

    if (error) throw error;

    res.json(updatedUser);
  } catch (err) {
    console.error("Error saving profile picture path:", err);
    res.status(500).json({ error: err.message });
  }
});


/* ==========================================================================
   PROFESSIONAL CONNECT HUB API
   ========================================================================== */

// Get list of CAs and Lawyers
app.get('/api/professionals', async (req, res) => {
  const { type, query } = req.query;

  try {
    const { data, error } = await supabase
      .from('professionals')
      .select('*, users:user_id(name, email)');

    if (error) throw error;

    // Flatten nested user details to match dashboard contracts
    let result = data.map(item => {
      let userObj = item.users;
      if (Array.isArray(userObj)) {
        userObj = userObj[0];
      }
      userObj = userObj || {};
      return {
        ...item,
        name: userObj.name || '',
        email: userObj.email || '',
        available_slots: JSON.parse(item.available_slots || "[]")
      };
    });

    if (type) {
      result = result.filter(item => item.type === type);
    }

    if (query) {
      const searchTerm = query.toLowerCase();
      result = result.filter(item => 
        item.name.toLowerCase().includes(searchTerm) ||
        item.specialization.toLowerCase().includes(searchTerm) ||
        (item.bio && item.bio.toLowerCase().includes(searchTerm))
      );
    }

    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Get individual professional profile
app.get('/api/professionals/:id', async (req, res) => {
  try {
    const { data: prof, error } = await supabase
      .from('professionals')
      .select('*, users:user_id(name, email)')
      .eq('id', req.params.id)
      .maybeSingle();

    if (error) throw error;
    if (!prof) {
      return res.status(404).json({ error: "Professional profile not found." });
    }

    let userObj = prof.users;
    if (Array.isArray(userObj)) {
      userObj = userObj[0];
    }
    userObj = userObj || {};

    const result = {
      ...prof,
      name: userObj.name || '',
      email: userObj.email || '',
      available_slots: JSON.parse(prof.available_slots || "[]")
    };
    delete result.users;

    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Get user bookings (depends on role: client vs lawyer/ca)
app.get('/api/bookings', async (req, res) => {
  const { id: userId, role } = req.user;
  try {
    if (role === 'client') {
      const { data, error } = await supabase
        .from('bookings')
        .select(`
          *,
          professionals:professional_id(
            title,
            type,
            hourly_rate,
            users:user_id(name, email)
          )
        `)
        .eq('user_id', userId)
        .order('date', { ascending: false });

      if (error) throw error;

      const bookings = data.map(b => {
        let prof = b.professionals;
        if (Array.isArray(prof)) {
          prof = prof[0];
        }
        prof = prof || {};

        let profUser = prof.users;
        if (Array.isArray(profUser)) {
          profUser = profUser[0];
        }
        profUser = profUser || {};

        return {
          ...b,
          title: prof.title,
          type: prof.type,
          hourly_rate: prof.hourly_rate,
          professional_name: profUser.name || '',
          professional_email: profUser.email || ''
        };
      });
      res.json(bookings);
    } else {
      // Find professional profile first
      const { data: prof, error: profErr } = await supabase
        .from('professionals')
        .select('id')
        .eq('user_id', userId)
        .maybeSingle();

      if (profErr) throw profErr;
      if (!prof) {
        return res.json([]);
      }

      const { data, error } = await supabase
        .from('bookings')
        .select(`
          *,
          users:user_id(
            id,
            name,
            email,
            gender,
            age,
            profession,
            annual_income,
            profile_picture_url
          )
        `)
        .eq('professional_id', prof.id)
        .order('date', { ascending: false });

      if (error) throw error;

      const bookings = data.map(b => {
        let client = b.users;
        if (Array.isArray(client)) {
          client = client[0];
        }
        client = client || {};
        return {
          ...b,
          client_name: client.name || '',
          client_email: client.email || '',
          client_gender: client.gender || '',
          client_age: client.age || '',
          client_profession: client.profession || '',
          client_annual_income: client.annual_income || '',
          client_profile_picture_url: client.profile_picture_url || ''
        };
      });
      res.json(bookings);
    }
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Book a consultation (client only)
app.post('/api/bookings', async (req, res) => {
  const { professional_id, date, time_slot, description } = req.body;
  const userId = req.user.id;

  if (req.user.role !== 'client') {
    return res.status(403).json({ error: "Only client accounts can book consultations." });
  }

  if (!professional_id || !date || !time_slot || !description) {
    return res.status(400).json({ error: "Missing required booking details (professional_id, date, time_slot, description)." });
  }

  try {
    // Check for double booking of the slot
    const { data: doubleBook, error: checkErr } = await supabase
      .from('bookings')
      .select('id')
      .eq('professional_id', professional_id)
      .eq('date', date)
      .eq('time_slot', time_slot)
      .neq('status', 'cancelled')
      .maybeSingle();

    if (checkErr) throw checkErr;
    if (doubleBook) {
      return res.status(400).json({ error: "This time slot has already been booked. Please choose another." });
    }

    // Insert booking
    const { data: booking, error: insertBookErr } = await supabase
      .from('bookings')
      .insert([{ user_id: userId, professional_id, date, time_slot, status: 'confirmed', description }])
      .select('id')
      .single();

    if (insertBookErr) throw insertBookErr;

    // Fetch professional's user_id to send greeting
    const { data: prof, error: fetchProfErr } = await supabase
      .from('professionals')
      .select('user_id')
      .eq('id', professional_id)
      .single();

    if (fetchProfErr) throw fetchProfErr;

    // Insert system automatic greeting message
    const { error: msgErr } = await supabase
      .from('messages')
      .insert([{
        booking_id: booking.id,
        sender_id: prof.user_id,
        receiver_id: userId,
        message_text: "Thank you for booking a consultation. Please explain details of your legal or financial query and upload any relevant documents here."
      }]);

    if (msgErr) throw msgErr;

    res.status(201).json({ message: "Consultation booked successfully.", bookingId: booking.id });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});


/* ==========================================================================
   MESSAGING / CHAT API
   ========================================================================== */

// Get all messages for a booking
app.get('/api/bookings/:id/messages', async (req, res) => {
  const bookingId = req.params.id;
  const userId = req.user.id;
  const role = req.user.role;

  try {
    const { data: booking, error: bookingErr } = await supabase
      .from('bookings')
      .select('user_id, professional_id')
      .eq('id', bookingId)
      .maybeSingle();

    if (bookingErr) throw bookingErr;
    if (!booking) {
      return res.status(404).json({ error: "Consultation not found." });
    }

    let authorized = false;
    if (role === 'client' && booking.user_id === userId) {
      authorized = true;
    } else if (role !== 'client') {
      const { data: prof, error: profErr } = await supabase
        .from('professionals')
        .select('id')
        .eq('user_id', userId)
        .maybeSingle();

      if (profErr) throw profErr;
      if (prof && booking.professional_id === prof.id) {
        authorized = true;
      }
    }

    if (!authorized) {
      return res.status(403).json({ error: "Access denied. You are not authorized to view this consultation." });
    }

    const { data: messages, error: messagesErr } = await supabase
      .from('messages')
      .select('*, users:sender_id(name)')
      .eq('booking_id', bookingId)
      .order('timestamp', { ascending: true });

    if (messagesErr) throw messagesErr;

    const result = messages.map(m => {
      const sender = m.users || {};
      return {
        ...m,
        sender_name: sender.name || ''
      };
    });

    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Send message within booking
app.post('/api/bookings/:id/messages', async (req, res) => {
  const bookingId = req.params.id;
  const senderId = req.user.id;
  const { message_text } = req.body;

  if (!message_text || message_text.trim() === '') {
    return res.status(400).json({ error: "Message cannot be empty." });
  }

  try {
    const { data: booking, error: bookingErr } = await supabase
      .from('bookings')
      .select('user_id, professionals:professional_id(user_id)')
      .eq('id', bookingId)
      .maybeSingle();

    if (bookingErr) throw bookingErr;
    if (!booking) {
      return res.status(404).json({ error: "Consultation booking not found." });
    }

    const clientUserId = booking.user_id;
    const profUserId = booking.professionals ? booking.professionals.user_id : null;

    // Determine receiver
    let receiverId;
    if (senderId === clientUserId) {
      receiverId = profUserId;
    } else if (senderId === profUserId) {
      receiverId = clientUserId;
    } else {
      return res.status(403).json({ error: "Access denied. You are not a participant in this consultation." });
    }

    const { data: newMsgId, error: insertMsgErr } = await supabase
      .from('messages')
      .insert([{ booking_id: bookingId, sender_id: senderId, receiver_id: receiverId, message_text }])
      .select('id')
      .single();

    if (insertMsgErr) throw insertMsgErr;

    const { data: newMessage, error: fetchMsgErr } = await supabase
      .from('messages')
      .select('*, users:sender_id(name)')
      .eq('id', newMsgId.id)
      .single();

    if (fetchMsgErr) throw fetchMsgErr;

    res.status(201).json({
      ...newMessage,
      sender_name: newMessage.users ? newMessage.users.name : ''
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});


/* ==========================================================================
   INSURANCE POLICY TRACKER API
   ========================================================================== */

// Get active user's policies
app.get('/api/policies', async (req, res) => {
  const userId = req.user.id;
  try {
    const { data, error } = await supabase
      .from('policies')
      .select('*')
      .eq('user_id', userId)
      .order('expiry_date', { ascending: true });

    if (error) throw error;
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Add a new policy
app.post('/api/policies', async (req, res) => {
  const userId = req.user.id;
  const { policy_name, provider, policy_type, coverage_amount, premium, expiry_date, co_pay, waiting_period, deductibles, exclusions } = req.body;

  if (!policy_name || !provider || !policy_type || !coverage_amount || !premium || !expiry_date) {
    return res.status(400).json({ error: "Missing mandatory fields (policy_name, provider, policy_type, coverage_amount, premium, expiry_date)." });
  }

  try {
    const { data: policy, error: policyErr } = await supabase
      .from('policies')
      .insert([{
        user_id: userId,
        policy_name,
        provider,
        policy_type,
        coverage_amount: parseFloat(coverage_amount),
        premium: parseFloat(premium),
        expiry_date,
        co_pay: co_pay || 'N/A',
        waiting_period: waiting_period || 'N/A',
        deductibles: deductibles || 'N/A',
        exclusions: exclusions || 'N/A'
      }])
      .select('*')
      .single();

    if (policyErr) throw policyErr;
    res.status(201).json(policy);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Edit existing policy
app.put('/api/policies/:id', async (req, res) => {
  const userId = req.user.id;
  const policyId = req.params.id;
  const { policy_name, provider, policy_type, coverage_amount, premium, expiry_date, co_pay, waiting_period, deductibles, exclusions } = req.body;

  try {
    // Validate ownership
    const { data: policy, error: checkErr } = await supabase
      .from('policies')
      .select('id')
      .eq('id', policyId)
      .eq('user_id', userId)
      .maybeSingle();

    if (checkErr) throw checkErr;
    if (!policy) {
      return res.status(404).json({ error: "Policy not found or unauthorized access." });
    }

    const { data: updated, error: updateErr } = await supabase
      .from('policies')
      .update({
        policy_name,
        provider,
        policy_type,
        coverage_amount: parseFloat(coverage_amount),
        premium: parseFloat(premium),
        expiry_date,
        co_pay,
        waiting_period,
        deductibles,
        exclusions
      })
      .eq('id', policyId)
      .select('*')
      .single();

    if (updateErr) throw updateErr;
    res.json(updated);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Delete a policy
app.delete('/api/policies/:id', async (req, res) => {
  const userId = req.user.id;
  const policyId = req.params.id;

  try {
    const { data: policy, error: checkErr } = await supabase
      .from('policies')
      .select('id')
      .eq('id', policyId)
      .eq('user_id', userId)
      .maybeSingle();

    if (checkErr) throw checkErr;
    if (!policy) {
      return res.status(404).json({ error: "Policy not found or unauthorized access." });
    }

    const { error: deleteErr } = await supabase
      .from('policies')
      .delete()
      .eq('id', policyId);

    if (deleteErr) throw deleteErr;
    res.json({ message: "Policy deleted successfully." });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});


/* ==========================================================================
   INSURANCE CLAIM HELPER ENGINE
   ========================================================================== */

// Evaluate Claim
app.post('/api/claims/analyze', async (req, res) => {
  const userId = req.user.id;
  const { policyId, incidentDescription, answers } = req.body;

  if (!policyId || !answers) {
    return res.status(400).json({ error: "Missing policyId or diagnostic questionnaire answers." });
  }

  try {
    const { data: policy, error } = await supabase
      .from('policies')
      .select('*')
      .eq('id', policyId)
      .eq('user_id', userId)
      .maybeSingle();

    if (error) throw error;
    if (!policy) {
      return res.status(404).json({ error: "Policy not found." });
    }

    let score = 100;
    let status = 'approved';
    const explanations = [];
    const recommendations = [];

    // Analyze based on policy type
    if (policy.policy_type === 'health') {
      if (answers.preExistingDisease) {
        if (!answers.activeWaitingPassed) {
          score -= 60;
          status = 'rejected';
          explanations.push(`Pre-existing illness claims fall within the policy exclusion waiting period. Your policy states: "${policy.waiting_period}".`);
          recommendations.push("Request a medical report from your primary doctor confirming this admission is unrelated to any pre-existing conditions or check if it qualifies under emergency stabilization.");
        } else {
          score -= 10;
          explanations.push("Illness was pre-existing, but waiting period has passed. Note that insurer will audit history thoroughly.");
        }
      }

      if (!answers.isNetworkHospital) {
        score -= 20;
        if (status !== 'rejected') status = 'partially_approved';
        explanations.push(`Hospital is outside the provider's cashless network. A room co-payment/deductible or reimbursement audit will apply.`);
        recommendations.push(`Your policy specifies: Co-pay of "${policy.co_pay}" and Deductibles of "${policy.deductibles}". File for a Reimbursement Claim within 15 days of discharge.`);
      }

      if (answers.hoursNotified > 24) {
        score -= 15;
        if (status === 'approved') status = 'under_review';
        explanations.push("Admission notification exceeded standard 24-hour window for emergency cases. Insurer may audit the reason for delay.");
        recommendations.push("Draft a written explanation outlining the medical emergency reasons for the notification delay to submit alongside your claim documentation.");
      }

    } else if (policy.policy_type === 'motor') {
      if (!answers.hasValidLicense) {
        score = 0;
        status = 'rejected';
        explanations.push("CLAIM EXCLUDED: The driver did not possess a valid driving license at the time of the incident, violating mandatory policy requirements.");
        recommendations.push("Consult a legal advisor immediately. Motor claim is contractually invalid without a valid license.");
      } else if (answers.underInfluence) {
        score = 0;
        status = 'rejected';
        explanations.push("CLAIM EXCLUDED: Driving under the influence of alcohol or narcotics voids all own-damage and third-party liabilities under standard insurance legalities.");
        recommendations.push("No coverage options are available under standard insurance contracts for DUI accidents.");
      }

      if (!answers.filedFir && (answers.isTheft || answers.isMajorAccident)) {
        score -= 40;
        if (status !== 'rejected') status = 'under_review';
        explanations.push("No FIR filed. The law in India mandates registering an First Information Report (FIR) with the local police for motor theft or accidents involving third-party injuries/property damage.");
        recommendations.push("Go to the nearest police station having jurisdiction over the accident site and file an FIR immediately. A copy is legally mandatory for claim filing.");
      }

      if (!answers.immediateReporting) {
        score -= 15;
        if (status === 'approved') status = 'under_review';
        explanations.push("Delay in reporting motor damage. Insurance clauses expect inspection before any repairs are initiated.");
        recommendations.push("Do NOT approve vehicle repairs at the garage until the insurance surveyor has completed their physical inspection and submitted the report.");
      }

    } else if (policy.policy_type === 'electronics') {
      if (answers.isLiquidDamage) {
        score -= 50;
        status = 'partially_approved';
        explanations.push(`Liquid damage is under partial exclusion: "${policy.exclusions}". A co-payment deductible applies.`);
        recommendations.push("Submit the device only to an authorized service center and obtain an itemized repair estimate listing liquid cleaning separately from component replacement.");
      }

      if (answers.repairAttempted) {
        score -= 40;
        status = 'rejected';
        explanations.push("Unauthorized third-party repair attempted prior to filing the claim, which violates the warranty and invalidates the electronics policy coverage.");
        recommendations.push("Ask the authorized service provider for a diagnosis report stating the original source of physical breakdown to see if it can be contested.");
      }
    } else {
      if (answers.delayInFiling) {
        score -= 20;
        status = 'under_review';
        explanations.push("General claim reporting delay. Insurance contracts require notification as soon as practically possible.");
        recommendations.push("Attach written proof of delay reasons (e.g. medical certificates or out-of-town logs).");
      }
    }

    if (score > 0 && status !== 'rejected') {
      explanations.push(`Standard policy deductibles will apply: "${policy.deductibles}".`);
    }

    if (score < 0) score = 0;
    
    const resultDetails = {
      status,
      score,
      explanations,
      recommendations,
      checkedAt: new Date().toISOString()
    };

    res.json(resultDetails);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/* ==========================================================================
   AI POLICY ANALYZER ENGINE (Gemini 1.5 Flash)
   ========================================================================== */

// Upload and analyze PDF policy
app.post('/api/policies/analyze/upload', uploadWrapper, async (req, res) => {
  const userId = req.user.id;
  const file = req.file;

  if (!file) {
    return res.status(400).json({ error: "No PDF file uploaded or file exceeds size limit (2MB)." });
  }

  // If in test mode (PORT 3001), bypass Gemini API, save mock policy and return mock summary data
  if (process.env.PORT === '3001' || process.env.PORT === 3001 || process.env.NODE_ENV === 'test') {
    try {
      const pdfUrl = `https://mock-supabase-storage/policy-documents/policy_${userId}_${Date.now()}.pdf`;
      const mockPolicy = {
        user_id: userId,
        policy_name: "Mock Health Insurance Policy",
        provider: "Mock Star Health",
        policy_type: "health",
        coverage_amount: 500000,
        premium: 10000,
        expiry_date: "2027-12-31",
        co_pay: "10%",
        waiting_period: "2 years",
        deductibles: "₹2,000",
        exclusions: "Cosmetic surgery, joint replacement waiting period",
        pdf_url: pdfUrl
      };

      const { data: inserted, error: insertErr } = await supabase
        .from('policies')
        .insert(mockPolicy)
        .select()
        .single();

      if (insertErr) {
        console.error("Mock Database policy insertion failed:", insertErr);
      }

      return res.json({
        summary: "### Document Overview\nThis is a mock health insurance policy analysis for automated testing.\n\n### What is Covered (Inclusions)\n- Inpatient hospitalization treatments.\n- Ambulance charges up to ₹2,000.\n- Pre-hospitalization expenses for 30 days.\n\n### What is Not Covered (Exclusions)\n- Cosmetic and plastic surgeries.\n- Waiting period of 2 years for joint replacement.\n- Outpatient treatments (OPD).\n\n### Key Recommendations\n- Always submit claims at network hospitals to utilize cashless facility.\n- File claims within 24 hours of admission.",
        filename: file.originalname,
        policy: inserted || null
      });
    } catch (err) {
      return res.status(500).json({ error: "Mock Save failed: " + err.message });
    }
  }

  // Check if Gemini API key exists
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    // Delete the file to save disk space
    try { fs.unlinkSync(file.path); } catch (e) {}
    return res.status(400).json({
      error: "GEMINI_API_KEY is not configured on the server. Please add your GEMINI_API_KEY to the .env file and restart the server."
    });
  }

  try {
    const genAI = new GoogleGenerativeAI(apiKey);
    const model = genAI.getGenerativeModel({
      model: "gemini-2.5-flash",
      generationConfig: { responseMimeType: "application/json" }
    });

    // Read file buffer and prepare inlineData
    const fileBuffer = fs.readFileSync(file.path);

    // Upload to Supabase Storage
    const pdfUrl = await uploadPdfToSupabase(userId, fileBuffer, file.originalname);

    const pdfPart = {
      inlineData: {
        data: fileBuffer.toString("base64"),
        mimeType: "application/pdf"
      }
    };

    const prompt = `
You are an expert lawyer and insurance advisor under Indian law.
Analyze the attached policy, contract, affidavit, or legal document.
Provide a clear, simple, and detailed explanation of the document in plain English, aimed at helping a layperson understand their rights and limits.

You MUST respond with a JSON object containing the following keys:
1. "summary": A string containing a clear, detailed, and simple markdown explanation of the document. Keep the markdown well-formatted with sections:
   - **Document Overview**: A summary of what this document is, the parties involved, term/duration, and primary goals.
   - **What is Covered (Inclusions)**: A detailed bullet list of what is legally covered or agreed upon.
   - **What is Not Covered (Exclusions)**: A detailed bullet list of what is explicitly excluded, any waiting periods, deductibles, or penalties.
   - **Key Recommendations**: 3 actionable suggestions for the user based on this contract (e.g. claim procedures, notice periods).
2. "policy_name": A clean name for the policy or document (e.g., "Supreme Health Plan", "Rent Agreement", "Indemnity Bond").
3. "provider": The organization, company, or second party issuing or involved in the document (e.g., "Star Health Insurance", "Landlord Name", "HDFC Bank").
4. "policy_type": Must be one of the following exact strings: "health", "life", "motor", "home", "electronics", or "other". If the document is not an insurance policy, use "other".
5. "coverage_amount": The sum insured or coverage limit as a number. If not applicable or not found, return 0.
6. "premium": The annual premium amount or cost/consideration as a number. If not applicable or not found, return 0.
7. "expiry_date": The expiry date of the policy/contract in "YYYY-MM-DD" format. If not found or not applicable, default to a date 1 year from now.
8. "co_pay": Co-payment terms/percentage if applicable, otherwise "N/A".
9. "waiting_period": Waiting period details for claims/actions if applicable, otherwise "N/A".
10. "deductibles": Deductibles details if applicable, otherwise "N/A".
11. "exclusions": Exclusions summary text if applicable, otherwise "N/A".
`;

    const result = await model.generateContent([pdfPart, prompt]);
    const response = await result.response;
    const responseText = response.text();

    let parsedData;
    try {
      parsedData = JSON.parse(responseText);
    } catch (parseErr) {
      console.warn("JSON parsing of AI output failed, using fallback:", parseErr);
      parsedData = {
        summary: responseText,
        policy_name: file.originalname.replace(/\.[^/.]+$/, ""),
        provider: "Unknown Provider",
        policy_type: "other",
        coverage_amount: 0,
        premium: 0,
        expiry_date: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString().split('T')[0],
        co_pay: "N/A",
        waiting_period: "N/A",
        deductibles: "N/A",
        exclusions: "N/A"
      };
    }

    // Insert into database
    const { data: insertedPolicy, error: insertErr } = await supabase
      .from('policies')
      .insert({
        user_id: userId,
        policy_name: parsedData.policy_name || file.originalname.replace(/\.[^/.]+$/, ""),
        provider: parsedData.provider || "Unknown Provider",
        policy_type: ['health', 'life', 'motor', 'home', 'electronics', 'other'].includes(parsedData.policy_type) ? parsedData.policy_type : 'other',
        coverage_amount: Number(parsedData.coverage_amount) || 0,
        premium: Number(parsedData.premium) || 0,
        expiry_date: parsedData.expiry_date || new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString().split('T')[0],
        co_pay: parsedData.co_pay || "N/A",
        waiting_period: parsedData.waiting_period || "N/A",
        deductibles: parsedData.deductibles || "N/A",
        exclusions: parsedData.exclusions || "N/A",
        pdf_url: pdfUrl
      })
      .select()
      .single();

    if (insertErr) {
      console.error("Database policy insertion failed:", insertErr);
    }

    res.json({
      summary: parsedData.summary || responseText,
      filename: file.originalname,
      policy: insertedPolicy || null
    });
  } catch (err) {
    console.error("AI upload analysis failed:", err);
    res.status(500).json({ error: "AI Analysis failed: " + err.message });
  }
});

// Chat/Q&A based on uploaded policy
app.post('/api/policies/analyze/chat', async (req, res) => {
  const userId = req.user.id;
  const { message, history } = req.body;

  if (!message) {
    return res.status(400).json({ error: "Missing query message." });
  }

  // Locate user's active PDF file
  const filePath = path.join(UPLOADS_DIR, `policy_${userId}.pdf`);
  if (!fs.existsSync(filePath)) {
    return res.status(400).json({ error: "No active document found. Please upload a PDF policy first." });
  }

  // If in test mode (PORT 3001), bypass Gemini API and return mock chat response
  if (process.env.PORT === '3001' || process.env.PORT === 3001 || process.env.NODE_ENV === 'test') {
    const response = `This is a mock response for: "${message}". In production, the AI will answer based on your document.`;
    try {
      await supabase.from('ai_chats').insert([
        { user_id: userId, chat_type: 'policy_analyzer', message_text: message, sender_role: 'user' },
        { user_id: userId, chat_type: 'policy_analyzer', message_text: response, sender_role: 'ai' }
      ]);
    } catch (dbErr) {
      console.error("Failed to log mock chat messages to DB:", dbErr);
    }
    return res.json({ response });
  }

  // Check if Gemini API key exists
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return res.status(400).json({
      error: "GEMINI_API_KEY is not configured on the server. Please add your GEMINI_API_KEY to the .env file."
    });
  }

  try {
    // Log user's question to the database
    try {
      await supabase.from('ai_chats').insert({
        user_id: userId,
        chat_type: 'policy_analyzer',
        message_text: message,
        sender_role: 'user'
      });
    } catch (dbErr) {
      console.error("Failed to log user chat message to DB:", dbErr);
    }

    const genAI = new GoogleGenerativeAI(apiKey);
    const model = genAI.getGenerativeModel({ model: "gemini-2.5-flash" });

    // Read the PDF from disk
    const fileBuffer = fs.readFileSync(filePath);
    const pdfPart = {
      inlineData: {
        data: fileBuffer.toString("base64"),
        mimeType: "application/pdf"
      }
    };

    // Format chat history for prompt context
    let historyContext = "";
    if (history && history.length > 0) {
      historyContext = history.map(h => `${h.role === 'user' ? 'User' : 'Assistant'}: ${h.content}`).join("\n") + "\n";
    }

    const prompt = `
You are a helpful expert assistant. You have access to the attached document (policy, contract, or affidavit).
Answer the user's question accurately based on the document's contents. If the document does not contain information to answer the question, state that clearly.

Conversation history so far:
${historyContext}

User Question: ${message}

Provide a concise, clear answer in plain language. Use bullet points or bold text if helpful.
`;

    const result = await model.generateContent([pdfPart, prompt]);
    const response = await result.response;
    const replyText = response.text();

    // Log AI's reply to the database
    try {
      await supabase.from('ai_chats').insert({
        user_id: userId,
        chat_type: 'policy_analyzer',
        message_text: replyText,
        sender_role: 'ai'
      });
    } catch (dbErr) {
      console.error("Failed to log AI chat response to DB:", dbErr);
    }

    res.json({
      response: replyText
    });
  } catch (err) {
    console.error("AI chat analysis failed:", err);
    res.status(500).json({ error: "AI Chat failed: " + err.message });
  }
});

// AI Legal & Financial Advisor Agent Chat
app.post('/api/agent/chat', async (req, res) => {
  const userId = req.user.id;
  const { message, history } = req.body;

  if (!message) {
    return res.status(400).json({ error: "Missing query message." });
  }

  // If in test mode (PORT 3001), bypass Gemini API and return mock response
  if (process.env.PORT === '3001' || process.env.PORT === 3001 || process.env.NODE_ENV === 'test') {
    const response = `This is a mock response for: "${message}". In production, the AI Agent will provide tailored legal & financial assistance.`;
    try {
      await supabase.from('ai_chats').insert([
        { user_id: userId, chat_type: 'ai_advisor', message_text: message, sender_role: 'user' },
        { user_id: userId, chat_type: 'ai_advisor', message_text: response, sender_role: 'ai' }
      ]);
    } catch (dbErr) {
      console.error("Failed to log mock agent chat messages to DB:", dbErr);
    }
    return res.json({ response });
  }

  // Check if Gemini API key exists
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return res.status(400).json({
      error: "GEMINI_API_KEY is not configured on the server. Please add your GEMINI_API_KEY to the .env file."
    });
  }

  try {
    // Log user's question to the database
    try {
      await supabase.from('ai_chats').insert({
        user_id: userId,
        chat_type: 'ai_advisor',
        message_text: message,
        sender_role: 'user'
      });
    } catch (dbErr) {
      console.error("Failed to log user agent chat message to DB:", dbErr);
    }

    const genAI = new GoogleGenerativeAI(apiKey);
    const systemInstruction = `You are LawnFin's premium AI Legal & Financial Advisor, with deep expertise in Indian law, compliance, tax, auditing, and insurance across all States and Union Territories.

Your capabilities:
1. Legal & CA Expertise: Cover all topics relevant to Lawyers (e.g., Indian Penal Code/Bharatiya Nyaya Sanhita, Civil Procedure, Indian Contract Act 1872, labor laws, state-specific property registration, family laws, litigation) and Chartered Accountants (e.g., Income Tax Act 1961, GST acts, auditing standards, company incorporation/ROC filing, tax planning, custom duties).
2. Insurance Specialization: Provide detailed information and advice on Life, Health, Motor (car/two-wheeler), Home, Property, and Electronics insurance.
3. Policy Comparison: When asked to compare policies, provide a objective, structured comparison based on standard Indian insurance offerings (e.g., coverage, exclusions, co-pay, premiums, claim settlement ratio, network hospitals/garages) tailored exclusively to the Indian market.
4. Tone & Persona: Be highly professional, supportive, clear, and objective. Break down complex legalese, clauses, and financial terms into plain English and regional analogies where appropriate.
5. Disclaimer: Always append a concise, professional disclaimer at the very end of your response, such as: "Disclaimer: This information is for educational guidance under Indian laws/regulations. Please consult a registered Advocate or Chartered Accountant for formal professional advice."
6. Formatting: Respond in beautifully structured Markdown using headers, bold text for key terminology, and clean bullet lists or tables for comparisons.`;

    const model = genAI.getGenerativeModel({
      model: "gemini-2.5-flash",
      systemInstruction: systemInstruction
    });

    // Format chat history for SDK (role: 'user' or 'model')
    const formattedHistory = (history || []).map(item => ({
      role: item.role === 'user' ? 'user' : 'model',
      parts: [{ text: item.content }]
    }));

    const chat = model.startChat({
      history: formattedHistory
    });

    const result = await chat.sendMessage(message);
    const response = await result.response;
    const replyText = response.text();

    // Log AI's response to the database
    try {
      await supabase.from('ai_chats').insert({
        user_id: userId,
        chat_type: 'ai_advisor',
        message_text: replyText,
        sender_role: 'ai'
      });
    } catch (dbErr) {
      console.error("Failed to log AI agent response to DB:", dbErr);
    }

    res.json({
      response: replyText
    });
  } catch (err) {
    console.error("AI Agent chat failed:", err);
    res.status(500).json({ error: "AI Agent chat failed: " + err.message });
  }
});

// GET endpoint to fetch AI chat logs
app.get('/api/ai-chats', async (req, res) => {
  const userId = req.user.id;
  const { type } = req.query; // 'policy_analyzer' or 'ai_advisor'

  if (!type || !['policy_analyzer', 'ai_advisor'].includes(type)) {
    return res.status(400).json({ error: "Invalid or missing chat type parameter." });
  }

  try {
    const { data, error } = await supabase
      .from('ai_chats')
      .select('message_text, sender_role, timestamp')
      .eq('user_id', userId)
      .eq('chat_type', type)
      .order('timestamp', { ascending: true });

    if (error) throw error;

    const formattedHistory = (data || []).map(item => ({
      role: item.sender_role === 'ai' ? 'assistant' : 'user',
      content: item.message_text,
      timestamp: item.timestamp
    }));

    res.json(formattedHistory);
  } catch (err) {
    console.error("Failed to retrieve chat history from database:", err);
    res.status(500).json({ error: "Failed to retrieve chat history: " + err.message });
  }
});

// DELETE endpoint to clear AI chat logs
app.delete('/api/ai-chats', async (req, res) => {
  const userId = req.user.id;
  const { type } = req.query; // 'policy_analyzer' or 'ai_advisor'

  if (!type || !['policy_analyzer', 'ai_advisor'].includes(type)) {
    return res.status(400).json({ error: "Invalid or missing chat type parameter." });
  }

  try {
    const { error } = await supabase
      .from('ai_chats')
      .delete()
      .eq('user_id', userId)
      .eq('chat_type', type);

    if (error) throw error;

    res.json({ success: true, message: "Chat history cleared successfully from database." });
  } catch (err) {
    console.error("Failed to clear chat history from database:", err);
    res.status(500).json({ error: "Failed to clear chat history: " + err.message });
  }
});

// Start server
app.listen(PORT, () => {
  console.log(`LawnFin server is successfully running on http://localhost:${PORT}`);
});
