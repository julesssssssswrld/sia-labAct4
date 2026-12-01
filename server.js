require('dotenv').config();
const express = require('express');
const path = require('path');
const cors = require('cors');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const mysql = require('mysql2/promise');
const redis = require('redis');
const http = require('http');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// Root URL -> login page
app.get('/', (req, res) => res.redirect('/login.html'));

// --- 1. DATABASE CONNECTION ---
const pool = mysql.createPool({
    host: process.env.DB_HOST,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    waitForConnections: true,
    connectionLimit: 10
});

// Confirm the pool can reach MySQL at startup (Post-Lab Checklist #1)
pool.getConnection()
    .then(conn => { console.log('MySQL pool created - connected to', process.env.DB_NAME); conn.release(); })
    .catch(err => console.log('MySQL error:', err.message));

// --- 2. REDIS PUB/SUB ---
// Two clients: a client in subscribe mode becomes listen-only,
// so one client publishes and the other one subscribes.
const redisPublisher = redis.createClient({ url: process.env.REDIS_URL });
const redisSubscriber = redis.createClient({ url: process.env.REDIS_URL });

(async () => {
    try {
        await redisPublisher.connect();
        await redisSubscriber.connect();
        console.log('Connected to Redis Message Broker');

        // Admin broadcast -> every connected browser (user/staff feeds)
        await redisSubscriber.subscribe('admin_broadcast', (message) => {
            io.emit('new_announcement', JSON.parse(message));
        });

        // Login events -> admin "Live Login Tracking" feed.
        // Subscribed ONCE at startup (instead of once per socket connection)
        // so listeners do not pile up every time a browser connects.
        await redisSubscriber.subscribe('user_login_events', (message) => {
            io.emit('user_logged_in', JSON.parse(message));
        });

        // Extra Credit (Option A): announcement deleted -> remove it from feeds live
        await redisSubscriber.subscribe('announcement_deleted', (message) => {
            io.emit('announcement_deleted', JSON.parse(message));
        });
    } catch (err) {
        console.log('Redis error:', err);
    }
})();

// --- 3. MIDDLEWARE ---
// Authentication: "who are you?"
const authenticateToken = (req, res, next) => {
    const authHeader = req.headers['authorization'];
    const token = authHeader && authHeader.split(' ')[1]; // "Bearer <token>"

    if (!token) return res.status(401).json({ error: 'Access Denied: No Token Provided' });

    jwt.verify(token, process.env.JWT_SECRET, (err, user) => {
        if (err) return res.status(403).json({ error: 'Invalid Token' });
        req.user = user; // { id, role, name, iat, exp }
        next();
    });
};

// Authorization: "are you allowed to do this?"
const isAdmin = (req, res, next) => {
    if (req.user.role !== 'admin') return res.status(403).json({ error: 'Admin privileges required' });
    next();
};

// --- 4. AUTHENTICATION ROUTES ---
app.post('/api/register', async (req, res) => {
    const { name, email, password } = req.body || {};

    if (!name || !email || !password) {
        return res.status(400).json({ error: 'All fields are required' });
    }

    try {
        const hashedPassword = await bcrypt.hash(password, 10);
        // Role is forced to 'user' for security (prevents privilege escalation)
        await pool.execute(
            'INSERT INTO users (name, email, password, role) VALUES (?, ?, ?, ?)',
            [name, email, hashedPassword, 'user']
        );
        res.status(201).json({ message: 'Registration successful' });
    } catch (err) {
        if (err.code === 'ER_DUP_ENTRY') {
            return res.status(409).json({ error: 'Email already exists' });
        }
        res.status(500).json({ error: 'Internal server error' });
    }
});

app.post('/api/login', async (req, res) => {
    const { email, password } = req.body || {};

    try {
        const [rows] = await pool.execute('SELECT * FROM users WHERE email = ?', [email]);
        const user = rows[0];

        if (!user || !(await bcrypt.compare(password, user.password))) {
            return res.status(401).json({ error: 'Invalid email or password' });
        }

        const token = jwt.sign(
            { id: user.id, role: user.role, name: user.name },
            process.env.JWT_SECRET,
            { expiresIn: '1h' }
        );

        await pool.execute('INSERT INTO login_logs (user_id) VALUES (?)', [user.id]);

        // Publish Login Event (asynchronous - admin dashboards get it via Socket.IO)
        await redisPublisher.publish('user_login_events', JSON.stringify({
            name: user.name, role: user.role, time: new Date().toLocaleTimeString()
        }));

        res.json({
            token,
            user: { id: user.id, name: user.name, email: user.email, role: user.role },
            redirectTo: `/${user.role}.html`
        });
    } catch (err) {
        res.status(500).json({ error: 'Server error' });
    }
});

// --- 5. SELF-SERVICE PROFILE ---
app.put('/api/profile', authenticateToken, async (req, res) => {
    const { name, email, currentPassword, newPassword } = req.body || {};

    try {
        const [rows] = await pool.execute('SELECT * FROM users WHERE id = ?', [req.user.id]);
        const user = rows[0];
        if (!user) return res.status(404).json({ error: 'User not found' });

        let updateQuery = 'UPDATE users SET name = ?, email = ? WHERE id = ?';
        let params = [name, email, req.user.id];

        if (newPassword) {
            if (!currentPassword) return res.status(400).json({ error: 'Current password required' });
            const match = await bcrypt.compare(currentPassword, user.password);
            if (!match) return res.status(401).json({ error: 'Current password is incorrect' });

            const hashedNew = await bcrypt.hash(newPassword, 10);
            updateQuery = 'UPDATE users SET name = ?, email = ?, password = ? WHERE id = ?';
            params = [name, email, hashedNew, req.user.id];
        }

        await pool.execute(updateQuery, params);
        res.json({ message: 'Profile updated', name, email });
    } catch (err) {
        if (err.code === 'ER_DUP_ENTRY') return res.status(409).json({ error: 'Email already in use' });
        res.status(500).json({ error: 'Internal server error' });
    }
});

// --- 6. ADMIN USER MANAGEMENT ---
app.get('/api/users', authenticateToken, isAdmin, async (req, res) => {
    // password is deliberately NOT selected
    const [rows] = await pool.execute('SELECT id, name, email, role FROM users');
    res.json(rows);
});

app.put('/api/users/:id', authenticateToken, isAdmin, async (req, res) => {
    const { name, email, role } = req.body || {};
    try {
        await pool.execute('UPDATE users SET name = ?, email = ?, role = ? WHERE id = ?',
            [name, email, role, req.params.id]);
        res.json({ message: 'User updated' });
    } catch (err) {
        if (err.code === 'ER_DUP_ENTRY') return res.status(409).json({ error: 'Email might already exist' });
        res.status(500).json({ error: 'Update failed' });
    }
});

app.delete('/api/users/:id', authenticateToken, isAdmin, async (req, res) => {
    if (parseInt(req.params.id) === req.user.id) {
        return res.status(403).json({ error: 'You cannot delete your own admin account' });
    }
    await pool.execute('DELETE FROM users WHERE id = ?', [req.params.id]);
    res.status(204).send();
});

// --- 7. ADMIN BROADCAST ---
app.post('/api/broadcast', authenticateToken, isAdmin, async (req, res) => {
    const { message } = req.body || {};
    if (!message) return res.status(400).json({ error: 'Message is required' });

    const [result] = await pool.execute('INSERT INTO announcements (message) VALUES (?)', [message]);
    const [rows] = await pool.execute('SELECT * FROM announcements WHERE id = ?', [result.insertId]);

    // Publish Broadcast Event
    await redisPublisher.publish('admin_broadcast', JSON.stringify(rows[0]));
    res.status(201).json(rows[0]);
});

// --- 8. EXTRA CREDIT (Option A): ANNOUNCEMENT HISTORY + DELETE ---
app.get('/api/announcements', authenticateToken, async (req, res) => {
    const [rows] = await pool.execute('SELECT * FROM announcements ORDER BY created_at DESC, id DESC LIMIT 50');
    res.json(rows);
});

app.delete('/api/announcements/:id', authenticateToken, isAdmin, async (req, res) => {
    const [result] = await pool.execute('DELETE FROM announcements WHERE id = ?', [req.params.id]);
    if (result.affectedRows === 0) return res.status(404).json({ error: 'Announcement not found' });

    // Tell every open dashboard to remove it from the feed (Pub/Sub)
    await redisPublisher.publish('announcement_deleted', JSON.stringify({ id: Number(req.params.id) }));
    res.status(204).send();
});

// --- 9. SOCKET.IO ---
io.on('connection', (socket) => {
    console.log('Client connected:', socket.id);
    socket.on('disconnect', () => console.log('Client left:', socket.id));
});

server.listen(process.env.PORT || 3000, () => console.log(`Server running on port ${process.env.PORT || 3000}`));
