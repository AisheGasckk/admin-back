const express = require('express');
const cors = require('cors');
const dotenv = require('dotenv');
const path = require('path');
const { testConnection } = require('./config/db');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcrypt');
const pool = require('./config/db').pool;

// Load environment variables only in development
if (process.env.NODE_ENV !== 'production') {
  dotenv.config();
}

const app = express();

// CORS configuration
const allowedOrigins = process.env.CORS_ORIGIN ? 
  process.env.CORS_ORIGIN.split(',') : 
  [
    'http://localhost:3001', 
    'http://localhost:3000',
    'https://aishegasckk.in',
    'https://www.aishegasckk.in'
  ];

app.use(cors({
  origin: allowedOrigins,
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH']
}));

// Middleware
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Request logging middleware (only in development)
if (process.env.NODE_ENV !== 'production') {
  app.use((req, res, next) => {
    // Skip logging health checks to reduce noise
    if (req.url !== '/health') {
      console.log(`${new Date().toISOString()} ${req.method} ${req.url}`);
    }
    next();
  });
}

// Middleware to verify JWT token
const authenticate = (req, res, next) => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ success: false, message: 'No token provided' });
  }
  const token = authHeader.split(' ')[1];
  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    req.user = decoded;
    next();
  } catch (error) {
    return res.status(401).json({ success: false, message: 'Invalid token' });
  }
};

// Import routes
const authRoutes = require('./routes/auth');
const adminRoutes = require('./adminbackend/route/adminRoutes');
const departmentRoutes = require('./dept-backend/route/deptroute');
const departmentUserRoutes = require('./adminbackend/route/departmentUserRoutes');
const officeUserRoutes = require('./adminbackend/route/officeuserroutes');
const submittedUserRoutes = require('./adminbackend/route/submittedUserRoutes');
// Office backend routes
const officeRoutes = require('./office-backend/route/officeRoute');
const officeDeptRoutes = require('./office-backend/route/officedeptRoutes');
// ADD PRINCIPLE BACKEND ROUTES
const principleRoutes = require('./principle-backend/route/principleroute');
// Import template routes - CORRECT PATH
const templateRoutes = require('./template-backend/routes/templateRoutes');

// Use routes properly - Order matters! Most specific routes first
app.use('/api/auth', authRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/department-user', departmentUserRoutes);
app.use('/api/office-user', officeUserRoutes);
app.use('/api/submitted-data', submittedUserRoutes);

// Office backend routes
app.use('/api/office', officeRoutes);
app.use('/api/office/officedept', officeDeptRoutes);

// ADD PRINCIPLE ROUTES
app.use('/api/principle', principleRoutes);
// Add template routes
app.use('/api/template', templateRoutes);

// Add backward compatibility route for direct /api/login
const { login, forgotPassword, verifyOtp, resetPassword } = require('./controllers/authController');
app.post('/api/login', login);
app.post('/api/forgot-password', forgotPassword);
app.post('/api/verify-otp', verifyOtp);
app.post('/api/reset-password', resetPassword);

// Department routes - use specific prefix instead of catch-all
app.use('/api/department', departmentRoutes);

// Health check endpoint (for hosting platform)
app.get('/health', async (req, res) => {
  try {
    // Test database connection
    await pool.query('SELECT 1');
    res.status(200).json({ 
      status: 'OK', 
      timestamp: new Date().toISOString(),
      database: 'Connected'
    });
  } catch (error) {
    res.status(503).json({ 
      status: 'ERROR', 
      timestamp: new Date().toISOString(),
      database: 'Disconnected'
    });
  }
});

// TEMPORARY network diagnostic: DNS + raw TCP test to the DB host (no credentials used).
// Remove after the database connection issue is solved.
app.get('/diag/db', async (req, res) => {
  const dns = require('dns').promises;
  const net = require('net');
  const host = process.env.DB_HOST;
  const port = parseInt(process.env.DB_PORT) || 3306;
  const targets = new Set(['82.25.121.30']);
  const out = { host, port, dns: null, tcp: {} };
  try {
    const addrs = await dns.lookup(host, { all: true });
    out.dns = addrs;
    addrs.forEach(a => targets.add(a.address));
  } catch (e) { out.dns = 'DNS error: ' + e.code; }
  const probe = (ip) => new Promise(resolve => {
    const start = Date.now();
    const s = net.connect({ host: ip, port });
    const done = (r) => { s.destroy(); resolve(r + ` (${Date.now() - start}ms)`); };
    s.setTimeout(8000, () => done('TIMEOUT'));
    s.once('connect', () => done('OPEN'));
    s.once('error', e => done('ERROR ' + e.code));
  });
  for (const ip of targets) out.tcp[ip] = await probe(ip);
  try {
    const r = await fetch('https://api.ipify.org?format=json');
    out.renderOutboundIp = (await r.json()).ip;
  } catch (e) { out.renderOutboundIp = 'unknown'; }
  res.json(out);
});

// Error handling middleware
app.use((err, req, res, next) => {
  console.error('Server Error:', err);
  res.status(500).json({
    success: false,
    message: 'Internal server error'
  });
});

const PORT = process.env.PORT || 5000;

// Start server
const startServer = () => {
  // Bind the port immediately so Render sees the service as up;
  // check the database in the background instead of blocking startup.
  app.listen(PORT, () => {
    console.log(`Server running on port ${PORT}`);
    testConnection().catch(err => console.error('DB check failed:', err));
  });
};

startServer();
