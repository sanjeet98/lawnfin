-- Enable any required extensions
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- 1. Drop existing tables if they exist (clean setup)
DROP TABLE IF EXISTS messages CASCADE;
DROP TABLE IF EXISTS bookings CASCADE;
DROP TABLE IF EXISTS policies CASCADE;
DROP TABLE IF EXISTS professionals CASCADE;
DROP TABLE IF EXISTS users CASCADE;

-- 2. Create Users Table
CREATE TABLE users (
  id SERIAL PRIMARY KEY,
  auth_id UUID UNIQUE, -- linked to Supabase auth.users.id
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  password TEXT NOT NULL,
  role TEXT CHECK (role IN ('client', 'lawyer', 'ca')) NOT NULL,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- 3. Create Professional Profiles Table
CREATE TABLE professionals (
  id SERIAL PRIMARY KEY,
  user_id INTEGER UNIQUE REFERENCES users (id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  type TEXT CHECK (type IN ('lawyer', 'ca')) NOT NULL,
  specialization TEXT NOT NULL,
  experience_years INTEGER NOT NULL,
  rating REAL DEFAULT 5.0,
  hourly_rate REAL NOT NULL,
  bio TEXT,
  profile_image TEXT,
  available_slots TEXT -- JSON string array of slots, e.g. '["10:00 AM", "11:00 AM", "02:00 PM"]'
);

-- 4. Create Bookings Table
CREATE TABLE bookings (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  professional_id INTEGER NOT NULL REFERENCES professionals (id) ON DELETE CASCADE,
  date TEXT NOT NULL, -- YYYY-MM-DD
  time_slot TEXT NOT NULL,
  status TEXT CHECK (status IN ('pending', 'confirmed', 'completed', 'cancelled')) DEFAULT 'pending',
  description TEXT,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- 5. Create Messages Table
CREATE TABLE messages (
  id SERIAL PRIMARY KEY,
  booking_id INTEGER NOT NULL REFERENCES bookings (id) ON DELETE CASCADE,
  sender_id INTEGER NOT NULL REFERENCES users (id) ON DELETE SET NULL,
  receiver_id INTEGER NOT NULL REFERENCES users (id) ON DELETE SET NULL,
  message_text TEXT NOT NULL,
  timestamp TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- 6. Create Insurance Policies Table
CREATE TABLE policies (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  policy_name TEXT NOT NULL,
  provider TEXT NOT NULL,
  policy_type TEXT CHECK (policy_type IN ('health', 'life', 'motor', 'home', 'electronics', 'other')) NOT NULL,
  coverage_amount REAL NOT NULL,
  premium REAL NOT NULL,
  expiry_date TEXT NOT NULL, -- YYYY-MM-DD
  co_pay TEXT DEFAULT 'N/A',
  waiting_period TEXT DEFAULT 'N/A',
  deductibles TEXT DEFAULT 'N/A',
  exclusions TEXT DEFAULT 'N/A',
  created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- Enable RLS (Row Level Security) - optional but default for Supabase
-- If you want public access for anonymous role, let's keep it simple by turning off RLS or creating simple open policies:
ALTER TABLE users DISABLE ROW LEVEL SECURITY;
ALTER TABLE professionals DISABLE ROW LEVEL SECURITY;
ALTER TABLE bookings DISABLE ROW LEVEL SECURITY;
ALTER TABLE messages DISABLE ROW LEVEL SECURITY;
ALTER TABLE policies DISABLE ROW LEVEL SECURITY;

-- 7. Sync Supabase Auth users to Public Users and Professionals Trigger Function
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger AS $$
DECLARE
  user_name TEXT;
  user_role TEXT;
  user_title TEXT;
  user_specialization TEXT;
  user_exp INTEGER;
  user_rate REAL;
  user_bio TEXT;
  default_slots TEXT;
  new_user_id INTEGER;
BEGIN
  -- Extract metadata or fallback
  user_name := COALESCE(new.raw_user_meta_data->>'name', split_part(new.email, '@', 1));
  user_role := COALESCE(new.raw_user_meta_data->>'role', 'client');
  
  -- Insert user into public.users
  INSERT INTO public.users (name, email, password, role, auth_id)
  VALUES (
    user_name,
    new.email,
    'SUPABASE_AUTHED', -- placeholder for Supabase authenticated/social accounts
    user_role,
    new.id
  )
  RETURNING id INTO new_user_id;

  -- If the role is a professional, create professional profile
  IF user_role = 'lawyer' OR user_role = 'ca' THEN
    user_title := COALESCE(new.raw_user_meta_data->>'title', 'Advisor');
    user_specialization := COALESCE(new.raw_user_meta_data->>'specialization', 'General Consulting');
    user_exp := COALESCE((new.raw_user_meta_data->>'experience_years')::integer, 1);
    user_rate := COALESCE((new.raw_user_meta_data->>'hourly_rate')::real, 1000.0);
    user_bio := COALESCE(new.raw_user_meta_data->>'bio', '');
    default_slots := '["09:00 AM", "10:00 AM", "11:00 AM", "02:00 PM", "03:00 PM", "04:00 PM"]';

    INSERT INTO public.professionals (user_id, title, type, specialization, experience_years, hourly_rate, bio, available_slots)
    VALUES (
      new_user_id,
      user_title,
      user_role,
      user_specialization,
      user_exp,
      user_rate,
      user_bio,
      default_slots
    );
  END IF;

  RETURN new;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

-- Trigger to execute function after new user creation in auth.users
CREATE OR REPLACE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();
