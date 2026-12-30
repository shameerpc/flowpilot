import mongoose from 'mongoose';
import { env } from './env.js';

export const connectDB = async (mongoUri = env.mongoUri) => {
  const connection = await mongoose.connect(mongoUri);
  console.log(`MongoDB connected: ${connection.connection.host}`);
  return connection;
};

export const disconnectDB = async () => {
  await mongoose.connection.close();
};
