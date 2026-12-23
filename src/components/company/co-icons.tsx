'use client';

/**
 * Company Module — string → Feather icon map.
 * The masters config and dashboard store icon keys as plain strings (they come
 * from the reference design vocabulary); this maps them onto react-icons/fi.
 */
import {
  FiHome, FiMapPin, FiBriefcase, FiLayers, FiAward, FiTag, FiDollarSign,
  FiGitBranch, FiUsers, FiUser, FiTool, FiShield, FiCreditCard, FiGlobe,
  FiPocket, FiGrid, FiSettings, FiPlus, FiSearch, FiDownload, FiFileText,
  FiCheck, FiAlertTriangle, FiX, FiEdit2, FiTrash2, FiChevronRight,
  FiChevronLeft, FiChevronDown, FiHash, FiLock, FiCalendar, FiEye, FiUpload, FiInfo,
  FiDatabase, FiBarChart2, FiClock, FiPhone, FiMail, FiExternalLink,
} from 'react-icons/fi';
import type { ComponentType } from 'react';

export const CO_ICONS: Record<string, ComponentType<{ className?: string }>> = {
  building: FiHome,
  factory: FiTool,
  pin: FiMapPin,
  briefcase: FiBriefcase,
  layers: FiLayers,
  award: FiAward,
  tag: FiTag,
  coins: FiDollarSign,
  split: FiGitBranch,
  users: FiUsers,
  user: FiUser,
  hardhat: FiTool,
  shield: FiShield,
  bank: FiCreditCard,
  globe: FiGlobe,
  wallet: FiPocket,
  grid: FiGrid,
  org: FiGitBranch,
  settings: FiSettings,
  plus: FiPlus,
  search: FiSearch,
  download: FiDownload,
  file: FiFileText,
  check: FiCheck,
  alert: FiAlertTriangle,
  x: FiX,
  pen: FiEdit2,
  trash: FiTrash2,
  chevRight: FiChevronRight,
  chevLeft: FiChevronLeft,
  chevDown: FiChevronDown,
  hash: FiHash,
  lock: FiLock,
  calendar: FiCalendar,
  eye: FiEye,
  upload: FiUpload,
  info: FiInfo,
  database: FiDatabase,
  chart: FiBarChart2,
  clock: FiClock,
  phone: FiPhone,
  mail: FiMail,
  link: FiExternalLink,
};

export function CoIcon({ name, className = 'w-4 h-4' }: { name: string; className?: string }) {
  const Cmp = CO_ICONS[name] || FiDatabase;
  return <Cmp className={className} />;
}
