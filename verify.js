const { supabase } = require('./database');

async function cleanDatabase() {
  // Delete records in appropriate order to respect foreign key constraints:
  // messages -> bookings -> policies -> professionals -> users
  const { error: msgErr } = await supabase.from('messages').delete().neq('id', 0);
  if (msgErr) console.warn("Warning clearing messages:", msgErr.message);

  const { error: bookingErr } = await supabase.from('bookings').delete().neq('id', 0);
  if (bookingErr) console.warn("Warning clearing bookings:", bookingErr.message);

  const { error: policyErr } = await supabase.from('policies').delete().neq('id', 0);
  if (policyErr) console.warn("Warning clearing policies:", policyErr.message);

  const { error: profErr } = await supabase.from('professionals').delete().neq('id', 0);
  if (profErr) console.warn("Warning clearing professionals:", profErr.message);

  const { error: userErr } = await supabase.from('users').delete().neq('id', 0);
  if (userErr) console.warn("Warning clearing users:", userErr.message);
}

async function runTests() {
  console.log("=== Running LawnFin Automated Verification ===");

  try {
    console.log("\n1. Cleaning database tables...");
    await cleanDatabase();
    console.log("✓ Database cleaned successfully.");

    // Start Express test server on PORT 3001
    console.log("\n2. Launching Express Server for API integration tests...");
    process.env.PORT = 3001;
    const serverModule = require('./server.js');
    
    // Wait a brief moment for Express to bind
    await new Promise(resolve => setTimeout(resolve, 1000));

    // A. Test Signup (Client)
    console.log("\n3. Testing Client Registration (POST /api/auth/signup)...");
    const clientSignupData = {
      name: "Sanjeet Kaul",
      email: "sanjeet@lawnfin.com",
      password: "password123",
      role: "client"
    };
    const signupRes1 = await fetch('http://localhost:3001/api/auth/signup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(clientSignupData)
    });
    if (!signupRes1.ok) {
      const errData = await signupRes1.json();
      throw new Error(`Client signup failed: ${errData.error || signupRes1.status}`);
    }
    const clientUser = await signupRes1.json();
    console.log(`  ✓ Registered Client ID: ${clientUser.id}`);

    // B. Test Signup (Lawyer)
    console.log("\n4. Testing Lawyer Registration (POST /api/auth/signup)...");
    const lawyerSignupData = {
      name: "Advocate Harish",
      email: "harish@lawnfin.com",
      password: "password123",
      role: "lawyer",
      title: "Senior Corporate Lawyer",
      specialization: "Corporate Law, Contracts",
      experience_years: 10,
      hourly_rate: 2000,
      bio: "10+ years advising startups."
    };
    const signupRes2 = await fetch('http://localhost:3001/api/auth/signup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(lawyerSignupData)
    });
    if (!signupRes2.ok) {
      const errData = await signupRes2.json();
      throw new Error(`Lawyer signup failed: ${errData.error || signupRes2.status}`);
    }
    const lawyerUser = await signupRes2.json();
    console.log(`  ✓ Registered Lawyer ID: ${lawyerUser.id}`);

    // C. Test Login (Client)
    console.log("\n5. Testing Client Login (POST /api/auth/login)...");
    const loginRes = await fetch('http://localhost:3001/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: "sanjeet@lawnfin.com", password: "password123" })
    });
    if (!loginRes.ok) {
      const errData = await loginRes.json();
      throw new Error(`Client login failed: ${errData.error || loginRes.status}`);
    }
    const loggedInUser = await loginRes.json();
    console.log(`  ✓ Logged in successfully: ${loggedInUser.name} (${loggedInUser.role})`);

    // D. Test Unauthorized Access (Missing header)
    console.log("\n6. Testing Route Protection (GET /api/policies without headers)...");
    const unauthRes = await fetch('http://localhost:3001/api/policies');
    console.log(`  ✓ Status: ${unauthRes.status} (Expected: 401)`);
    if (unauthRes.status !== 401) throw new Error("Route protection check failed.");

    // E. Test Authorized Access (Adding a policy)
    console.log("\n7. Testing Authorized Request (POST /api/policies with client header)...");
    const testPolicy = {
      policy_name: "Supreme Health Plan",
      provider: "Star Health",
      policy_type: "health",
      coverage_amount: 500000,
      premium: 12000,
      expiry_date: "2027-12-31",
      co_pay: "10%",
      waiting_period: "2 years",
      deductibles: "₹5,000",
      exclusions: "Cosmetics"
    };
    const policyAddRes = await fetch('http://localhost:3001/api/policies', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-user-id': clientUser.id.toString()
      },
      body: JSON.stringify(testPolicy)
    });
    if (!policyAddRes.ok) {
      const errData = await policyAddRes.json();
      throw new Error(`Policy insertion failed: ${errData.error}`);
    }
    const addedPolicy = await policyAddRes.json();
    console.log(`  ✓ Added policy successfully ID: ${addedPolicy.id}`);

    // F. Test Claim Analysis
    console.log("\n8. Testing Claim Evaluation Engine (POST /api/claims/analyze)...");
    const claimPayload = {
      policyId: addedPolicy.id,
      incidentDescription: "Hospitalized due to acute surgery",
      answers: {
        preExistingDisease: true,
        activeWaitingPassed: false,
        isNetworkHospital: false,
        hoursNotified: 36
      }
    };
    const claimRes = await fetch('http://localhost:3001/api/claims/analyze', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-user-id': clientUser.id.toString()
      },
      body: JSON.stringify(claimPayload)
    });
    if (!claimRes.ok) {
      const errData = await claimRes.json();
      throw new Error(`Claim analysis failed: ${errData.error}`);
    }
    const claimAnalysis = await claimRes.json();
    console.log(`  ✓ Claim status: ${claimAnalysis.status} (Score: ${claimAnalysis.score}%)`);
    console.log(`  ✓ Recommendations count: ${claimAnalysis.recommendations.length}`);

    // G. Test AI Policy Analyzer Upload
    console.log("\n9. Testing AI Policy Analyzer Upload (POST /api/policies/analyze/upload)...");
    const formData = new FormData();
    const mockPdfBuffer = Buffer.from("%PDF-1.4 ... mock pdf content ...");
    const blob = new Blob([mockPdfBuffer], { type: 'application/pdf' });
    formData.append('policy_file', blob, 'test_policy.pdf');

    const uploadRes = await fetch('http://localhost:3001/api/policies/analyze/upload', {
      method: 'POST',
      headers: {
        'x-user-id': clientUser.id.toString()
      },
      body: formData
    });
    if (!uploadRes.ok) {
      const errData = await uploadRes.json();
      throw new Error(`AI upload failed: ${errData.error || uploadRes.statusText}`);
    }
    const uploadData = await uploadRes.json();
    console.log(`  ✓ AI summary: ${uploadData.summary.substring(0, 50)}...`);

    // H. Test AI Policy Analyzer Chat
    console.log("\n10. Testing AI Policy Analyzer Chat (POST /api/policies/analyze/chat)...");
    const chatRes = await fetch('http://localhost:3001/api/policies/analyze/chat', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-user-id': clientUser.id.toString()
      },
      body: JSON.stringify({
        message: "Is dental coverage included?",
        history: []
      })
    });
    if (!chatRes.ok) {
      const errData = await chatRes.json();
      throw new Error(`AI chat failed: ${errData.error || chatRes.statusText}`);
    }
    const chatData = await chatRes.json();
    console.log(`  ✓ AI response: ${chatData.response}`);

    console.log("\n✓ All automated API, Database, and Flow checks passed successfully!");
    process.exit(0);
  } catch (err) {
    console.error("\n❌ Verification Failed:", err.message);
    process.exit(1);
  }
}

runTests();
