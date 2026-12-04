const express = require('express');
const cors = require('cors');
const dotenv = require('dotenv');
const path = require('path');
const { testConnection, DB_MODE } = require('./config/db');
const pool = require('./config/db').pool;
const { reportServerError } = require('./utils/errorAlert');

// Load environment variables only in development
if (process.env.NODE_ENV !== 'production') {
  dotenv.config();
}

const app = express();

// CORS configuration
const allowedOrigins = process.env.CORS_ORIGIN ? 
  process.env.CORS_ORIGIN.split(',').map(o => o.trim()).filter(Boolean) :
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

// After any change to user accounts (lock, delete, edit), forget cached logins at once,
// so a locked or deleted user is refused immediately (see middleware/auth.js).
const { clearIdentityCache } = require('./middleware/auth');
app.use(['/api/admin', '/api/department-user', '/api/office-user'], (req, res, next) => {
  if (req.method !== 'GET') res.on('finish', clearIdentityCache);
  next();
});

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

// Error handling middleware
app.use((err, req, res, next) => {
  console.error('Server Error:', err);
  // Email the owner (throttled, never blocks the response).
  reportServerError('Unhandled request error', err, {
    method: req.method,
    url: req.originalUrl,
    mode: DB_MODE,
  });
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
    testConnection()
      .then(ok => {
        if (!ok) {
          reportServerError(
            'Database connection failed at startup',
            new Error('testConnection() returned false after all retries'),
            { mode: DB_MODE }
          );
        }
      })
      .catch(err => {
        console.error('DB check failed:', err);
        reportServerError('Database check crashed at startup', err, { mode: DB_MODE });
      });
  });
};

// Last-resort guards: email the owner if something slips past the route handlers.
// We log and alert but do NOT force-exit, so a single bad request can't take the site down
// (Render would otherwise restart and users would see downtime).
process.on('unhandledRejection', reason => {
  console.error('Unhandled Rejection:', reason);
  reportServerError('Unhandled promise rejection', reason instanceof Error ? reason : new Error(String(reason)), { mode: DB_MODE });
});
process.on('uncaughtException', err => {
  console.error('Uncaught Exception:', err);
  reportServerError('Uncaught exception', err, { mode: DB_MODE });
});

startServer();
