const express = require('express');
const mongoose = require('mongoose');
const cors = require('cors');
const dotenv = require('dotenv');
const path = require('path');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');

dotenv.config();

const app = express();
const PORT = process.env.PORT || 5000;
const MONGO_URI = process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/task-management';

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, '..', 'public')));

const UserSchema = new mongoose.Schema({
  username: { type: String, required: true, unique: true },
  password: { type: String, required: true }
});

const TaskSchema = new mongoose.Schema({
  title: { type: String, required: true },
  description: { type: String },
  completed: { type: Boolean, default: false },
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  createdAt: { type: Date, default: Date.now }
});

const User = mongoose.model('User', UserSchema);
const Task = mongoose.model('Task', TaskSchema);

const memoryStore = { users: [], tasks: [] };
let usingMemoryStore = false;

function generateToken(user) {
  return jwt.sign({ id: user._id, username: user.username }, process.env.JWT_SECRET || 'devsecret', { expiresIn: '7d' });
}

function generateId() {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function authMiddleware(req, res, next) {
  const authHeader = req.headers.authorization;
  if (!authHeader) return res.status(401).json({ message: 'No token provided' });
  const token = authHeader.split(' ')[1];
  jwt.verify(token, process.env.JWT_SECRET || 'devsecret', (err, decoded) => {
    if (err) return res.status(401).json({ message: 'Invalid token' });
    req.user = decoded;
    next();
  });
}

async function findUserByUsername(username) {
  if (usingMemoryStore) {
    return memoryStore.users.find((user) => user.username === username) || null;
  }
  return User.findOne({ username });
}

async function saveUser(userData) {
  if (usingMemoryStore) {
    const user = { _id: generateId(), ...userData };
    memoryStore.users.push(user);
    return user;
  }
  const user = new User(userData);
  await user.save();
  return user;
}

async function getTasksForUser(userId) {
  if (usingMemoryStore) {
    return memoryStore.tasks.filter((task) => task.userId === userId).sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  }
  return Task.find({ userId }).sort({ createdAt: -1 });
}

async function createTaskForUser(taskData) {
  if (usingMemoryStore) {
    const task = { _id: generateId(), ...taskData, createdAt: new Date() };
    memoryStore.tasks.push(task);
    return task;
  }
  const task = new Task(taskData);
  await task.save();
  return task;
}

async function updateTaskForUser(taskId, userId, updates) {
  if (usingMemoryStore) {
    const index = memoryStore.tasks.findIndex((task) => task._id === taskId && task.userId === userId);
    if (index === -1) return null;
    memoryStore.tasks[index] = { ...memoryStore.tasks[index], ...updates };
    return memoryStore.tasks[index];
  }
  return Task.findOneAndUpdate({ _id: taskId, userId }, updates, { new: true });
}

async function deleteTaskForUser(taskId, userId) {
  if (usingMemoryStore) {
    const index = memoryStore.tasks.findIndex((task) => task._id === taskId && task.userId === userId);
    if (index === -1) return null;
    const [deletedTask] = memoryStore.tasks.splice(index, 1);
    return deletedTask;
  }
  return Task.findOneAndDelete({ _id: taskId, userId });
}

app.post('/api/register', async (req, res) => {
  try {
    const { username, password } = req.body;
    if (!username || !password) return res.status(400).json({ message: 'Username and password are required' });

    const existingUser = await findUserByUsername(username);
    if (existingUser) return res.status(400).json({ message: 'User already exists' });

    const hashedPassword = await bcrypt.hash(password, 10);
    const user = await saveUser({ username, password: hashedPassword });

    res.status(201).json({ token: generateToken(user), user: { id: user._id, username: user.username } });
  } catch (error) {
    res.status(500).json({ message: 'Registration failed', error: error.message });
  }
});

app.post('/api/login', async (req, res) => {
  try {
    const { username, password } = req.body;
    const user = await findUserByUsername(username);
    if (!user) return res.status(400).json({ message: 'Invalid credentials' });

    const valid = await bcrypt.compare(password, user.password);
    if (!valid) return res.status(400).json({ message: 'Invalid credentials' });

    res.json({ token: generateToken(user), user: { id: user._id, username: user.username } });
  } catch (error) {
    res.status(500).json({ message: 'Login failed', error: error.message });
  }
});

app.get('/api/tasks', authMiddleware, async (req, res) => {
  const tasks = await getTasksForUser(req.user.id);
  res.json(tasks);
});

app.post('/api/tasks', authMiddleware, async (req, res) => {
  try {
    const task = await createTaskForUser({ ...req.body, userId: req.user.id });
    res.status(201).json(task);
  } catch (error) {
    res.status(500).json({ message: 'Failed to create task', error: error.message });
  }
});

app.put('/api/tasks/:id', authMiddleware, async (req, res) => {
  try {
    const task = await updateTaskForUser(req.params.id, req.user.id, req.body);
    if (!task) return res.status(404).json({ message: 'Task not found' });
    res.json(task);
  } catch (error) {
    res.status(500).json({ message: 'Failed to update task', error: error.message });
  }
});

app.delete('/api/tasks/:id', authMiddleware, async (req, res) => {
  try {
    const task = await deleteTaskForUser(req.params.id, req.user.id);
    if (!task) return res.status(404).json({ message: 'Task not found' });
    res.json({ message: 'Task deleted successfully' });
  } catch (error) {
    res.status(500).json({ message: 'Failed to delete task', error: error.message });
  }
});

app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, '..', 'public', 'index.html'));
});

async function startServer() {
  try {
    await mongoose.connect(MONGO_URI, { serverSelectionTimeoutMS: 3000 });
    console.log('MongoDB connected');
  } catch (error) {
    usingMemoryStore = true;
    console.warn('MongoDB unavailable, using in-memory storage:', error.message);
  }

  app.listen(PORT, () => console.log(`Server running on port ${PORT}`));
}

startServer();
