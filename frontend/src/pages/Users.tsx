import { useState, useEffect } from 'react';
import { Layout } from '../components/Layout';
import { Tooltip } from '../components/Tooltip';
import { Loading } from '../components/Loading';
import { Users as UsersIcon, Plus, Edit, Trash2, Save, X, Shield, User } from 'lucide-react';

interface User {
  id: number;
  username: string;
  email: string;
  is_admin: boolean;
  is_active: boolean;
  last_login: string | null;
  created_at: string;
  customer_ids?: number[];
}

interface Customer {
  id: number;
  name: string;
  company: string | null;
}

interface UserFormData {
  username: string;
  email: string;
  password: string;
  isAdmin: boolean;
  customerIds: number[];
}

export function Users() {
  const [loading, setLoading] = useState(true);
  const [users, setUsers] = useState<User[]>([]);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [showModal, setShowModal] = useState(false);
  const [editingUser, setEditingUser] = useState<User | null>(null);
  const [formData, setFormData] = useState<UserFormData>({
    username: '',
    email: '',
    password: '',
    isAdmin: false,
    customerIds: []
  });
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);

  useEffect(() => {
    loadUsers();
    loadCustomers();
  }, []);

  const loadCustomers = async () => {
    try {
      const response = await fetch('/api/customers', { credentials: 'include' });
      if (!response.ok) throw new Error('Failed to load customers');
      setCustomers(await response.json());
    } catch (err) {
      console.error('Failed to load customers:', err);
    }
  };

  const loadUsers = async () => {
    try {
      setLoading(true);
      const response = await fetch('/api/users', {
        headers: {
          'Authorization': `Bearer ${localStorage.getItem('token')}`
        }
      });

      if (!response.ok) throw new Error('Failed to load users');

      const data = await response.json();
      setUsers(data);
    } catch (err) {
      console.error('Failed to load users:', err);
      setMessage({ type: 'error', text: 'Failed to load users' });
    } finally {
      setLoading(false);
    }
  };

  const handleAddUser = () => {
    setEditingUser(null);
    setFormData({
      username: '',
      email: '',
      password: '',
      isAdmin: false,
      customerIds: []
    });
    setShowModal(true);
  };

  const handleEditUser = (user: User) => {
    setEditingUser(user);
    setFormData({
      username: user.username,
      email: user.email,
      password: '',
      isAdmin: user.is_admin,
      customerIds: user.customer_ids || []
    });
    setShowModal(true);
  };

  const handleSave = async () => {
    try {
      const url = editingUser
        ? `/api/users/${editingUser.id}`
        : '/api/users';

      const method = editingUser ? 'PUT' : 'POST';

      const response = await fetch(url, {
        method,
        headers: {
          'Authorization': `Bearer ${localStorage.getItem('token')}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(formData)
      });

      if (!response.ok) {
        const error = await response.json();
        throw new Error(error.error || 'Failed to save user');
      }

      setMessage({
        type: 'success',
        text: editingUser ? 'User updated successfully' : 'User created successfully'
      });
      setShowModal(false);
      loadUsers();
      setTimeout(() => setMessage(null), 3000);
    } catch (err: any) {
      setMessage({ type: 'error', text: err.message });
    }
  };

  const handleDelete = async (userId: number) => {
    setConfirmDeleteId(null);
    try {
      const response = await fetch(`/api/users/${userId}`, {
        method: 'DELETE',
        headers: {
          'Authorization': `Bearer ${localStorage.getItem('token')}`
        }
      });

      if (!response.ok) throw new Error('Failed to delete user');

      setMessage({ type: 'success', text: 'User deleted successfully' });
      loadUsers();
      setTimeout(() => setMessage(null), 3000);
    } catch {
      setMessage({ type: 'error', text: 'Failed to delete user' });
    }
  };

  const formatDate = (date: string | null) => {
    if (!date) return 'Never';
    return new Date(date).toLocaleString();
  };

  if (loading) {
    return (
      <Layout>
        <Loading />
      </Layout>
    );
  }

  return (
    <Layout>
      <div className="space-y-6">
        {/* Header */}
        <div className="flex max-lg:flex-wrap items-center justify-between max-lg:gap-y-3">
          <div>
            <h1 className="text-3xl font-bold text-gray-900 dark:text-gray-100 flex items-center gap-3">
              <UsersIcon className="h-8 w-8" />
              User Management
            </h1>
            <p className="mt-1 text-sm text-gray-600 dark:text-gray-400">
              Manage users and their permissions
            </p>
          </div>
          <Tooltip text="Create a new St0r user account" position="bottom">
            <button
              onClick={handleAddUser}
              className="btn btn-primary flex items-center gap-2"
            >
              <Plus className="h-4 w-4" />
              Add User
            </button>
          </Tooltip>
        </div>

        {/* Message */}
        {message && (
          <div className={`rounded-lg p-4 ${
            message.type === 'success'
              ? 'bg-green-50 dark:bg-green-900/20 text-green-800 dark:text-green-200 border border-green-200 dark:border-green-800'
              : 'bg-red-50 dark:bg-red-900/20 text-red-800 dark:text-red-200 border border-red-200 dark:border-red-800'
          }`}>
            {message.text}
          </div>
        )}

        {/* Users List */}
        <div className="card">
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead>
                <tr className="border-b border-gray-200 dark:border-gray-700">
                  <th className="text-left py-3 px-4 text-sm font-semibold text-gray-900 dark:text-gray-100">User</th>
                  <th className="text-left py-3 px-4 text-sm font-semibold text-gray-900 dark:text-gray-100">Email</th>
                  <th className="text-left py-3 px-4 text-sm font-semibold text-gray-900 dark:text-gray-100">Role</th>
                  <th className="text-left py-3 px-4 text-sm font-semibold text-gray-900 dark:text-gray-100">Last Login</th>
                  <th className="text-left py-3 px-4 text-sm font-semibold text-gray-900 dark:text-gray-100">Status</th>
                  <th className="text-right py-3 px-4 text-sm font-semibold text-gray-900 dark:text-gray-100">Actions</th>
                </tr>
              </thead>
              <tbody>
                {users.map((user) => (
                  <tr key={user.id} className="border-b border-gray-100 dark:border-gray-700 hover:bg-gray-50 dark:hover:bg-gray-700/50">
                    <td className="py-3 px-4">
                      <div className="flex items-center gap-2">
                        <Tooltip text={user.is_admin ? 'Administrator — full access to all settings' : 'Read-only user — limited to the endpoints of its assigned customers'} position="right">
                          {user.is_admin ? (
                            <Shield className="h-5 w-5 text-primary-600 dark:text-primary-400" />
                          ) : (
                            <User className="h-5 w-5 text-gray-600 dark:text-gray-400" />
                          )}
                        </Tooltip>
                        <span className="font-medium text-gray-900 dark:text-gray-100">{user.username}</span>
                      </div>
                    </td>
                    <td className="py-3 px-4 text-gray-600 dark:text-gray-400">{user.email}</td>
                    <td className="py-3 px-4">
                      <Tooltip text={user.is_admin ? 'Administrator — has full access to all settings and data' : 'Read-only user — can view only the endpoints of its assigned customers and cannot change anything'}>
                        <span className={`inline-flex items-center rounded-full px-2 py-1 text-xs font-medium cursor-default ${
                          user.is_admin
                            ? 'bg-primary-100 dark:bg-primary-900/30 text-primary-800 dark:text-primary-200'
                            : 'bg-gray-100 dark:bg-gray-700 text-gray-800 dark:text-gray-200'
                        }`}>
                          {user.is_admin ? 'Administrator' : 'Read-only'}
                        </span>
                      </Tooltip>
                      {!user.is_admin && (
                        <div className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                          {(user.customer_ids || []).length === 0
                            ? 'No customer assigned — sees nothing'
                            : customers
                                .filter((c) => (user.customer_ids || []).includes(c.id))
                                .map((c) => c.name)
                                .join(', ')}
                        </div>
                      )}
                    </td>
                    <td className="py-3 px-4 text-sm text-gray-600 dark:text-gray-400">
                      <Tooltip text={user.last_login ? `Last logged in on ${new Date(user.last_login).toLocaleString()}` : 'This user has never logged in'}>
                        <span className="cursor-default">{formatDate(user.last_login)}</span>
                      </Tooltip>
                    </td>
                    <td className="py-3 px-4">
                      <Tooltip text={user.is_active ? 'Account is active — this user can log in' : 'Account is inactive — this user cannot log in'}>
                        <span className={`inline-flex items-center rounded-full px-2 py-1 text-xs font-medium cursor-default ${
                          user.is_active
                            ? 'bg-green-100 dark:bg-green-900/30 text-green-800 dark:text-green-200'
                            : 'bg-red-100 dark:bg-red-900/30 text-red-800 dark:text-red-200'
                        }`}>
                          {user.is_active ? 'Active' : 'Inactive'}
                        </span>
                      </Tooltip>
                    </td>
                    <td className="py-3 px-4 text-right">
                      <div className="flex justify-end gap-2">
                        <Tooltip text="Edit user details and permissions">
                          <button
                            onClick={() => handleEditUser(user)}
                            className="p-2 text-primary-600 dark:text-primary-400 hover:bg-primary-50 dark:hover:bg-primary-900/20 rounded-sm"
                          >
                            <Edit className="h-4 w-4" />
                          </button>
                        </Tooltip>
                        {confirmDeleteId === user.id ? (
                          <span className="flex items-center gap-2 text-sm text-gray-700 dark:text-gray-300">
                            Delete {user.username}?
                            <button onClick={() => handleDelete(user.id)} className="px-2 py-1 rounded-sm bg-red-600 hover:bg-red-700 text-white">Delete</button>
                            <button onClick={() => setConfirmDeleteId(null)} className="px-2 py-1 rounded-sm bg-gray-100 dark:bg-gray-700 hover:bg-gray-200 dark:hover:bg-gray-600">Cancel</button>
                          </span>
                        ) : (
                          <Tooltip text="Delete this user account permanently">
                            <button
                              onClick={() => setConfirmDeleteId(user.id)}
                              className="p-2 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-900/20 rounded-sm"
                            >
                              <Trash2 className="h-4 w-4" />
                            </button>
                          </Tooltip>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {/* Modal */}
      {showModal && (
        <div className="fixed inset-0 max-lg:p-4 bg-black/50 flex items-center-safe overflow-y-auto justify-center z-50">
          <div className="bg-white dark:bg-gray-800 rounded-lg p-6 max-w-md w-full mx-4">
            <h2 className="text-xl font-bold text-gray-900 dark:text-gray-100 mb-4">
              {editingUser ? 'Edit User' : 'Add New User'}
            </h2>

            <div className="space-y-4">
              <div>
                <label className="label">Username</label>
                <input
                  type="text"
                  value={formData.username}
                  onChange={(e) => setFormData({ ...formData, username: e.target.value })}
                  className="input"
                  disabled={!!editingUser}
                />
              </div>

              <div>
                <label className="label">Email</label>
                <input
                  type="email"
                  value={formData.email}
                  onChange={(e) => setFormData({ ...formData, email: e.target.value })}
                  className="input"
                />
              </div>

              <div>
                <label className="label">
                  Password {editingUser && '(leave blank to keep current)'}
                </label>
                <input
                  type="password"
                  value={formData.password}
                  onChange={(e) => setFormData({ ...formData, password: e.target.value })}
                  className="input"
                  placeholder={editingUser ? 'Leave blank to keep current' : 'Enter password'}
                  autoComplete="new-password"
                />
              </div>

              <div className="flex items-center gap-2">
                <input
                  type="checkbox"
                  id="isAdmin"
                  checked={formData.isAdmin}
                  onChange={(e) => setFormData({ ...formData, isAdmin: e.target.checked })}
                  className="h-4 w-4 rounded-sm border-gray-300 text-primary-600 focus:ring-primary-500"
                />
                <label htmlFor="isAdmin" className="text-sm font-medium text-gray-900 dark:text-gray-100">
                  Administrator
                </label>
              </div>

              {!formData.isAdmin && (
                <div>
                  <label className="label">Customers</label>
                  <p className="mb-2 text-xs text-gray-500 dark:text-gray-400">
                    Read-only accounts see only the endpoints assigned to the customers ticked
                    here. With none ticked the account sees nothing.
                  </p>
                  {customers.length === 0 ? (
                    <p className="text-sm text-gray-500 dark:text-gray-400">
                      No customers defined yet — create one on the Customers page first.
                    </p>
                  ) : (
                    <div className="max-h-40 space-y-1 overflow-y-auto rounded-sm border border-gray-200 dark:border-gray-700 p-2">
                      {customers.map((customer) => (
                        <label key={customer.id} className="flex items-center gap-2 text-sm text-gray-900 dark:text-gray-100">
                          <input
                            type="checkbox"
                            checked={formData.customerIds.includes(customer.id)}
                            onChange={(e) =>
                              setFormData({
                                ...formData,
                                customerIds: e.target.checked
                                  ? [...formData.customerIds, customer.id]
                                  : formData.customerIds.filter((id) => id !== customer.id)
                              })
                            }
                            className="h-4 w-4 rounded-sm border-gray-300 text-primary-600 focus:ring-primary-500"
                          />
                          {customer.name}
                          {customer.company && (
                            <span className="text-xs text-gray-500 dark:text-gray-400">({customer.company})</span>
                          )}
                        </label>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="flex justify-end gap-2 mt-6">
              <button
                onClick={() => setShowModal(false)}
                className="btn btn-secondary flex items-center gap-2"
              >
                <X className="h-4 w-4" />
                Cancel
              </button>
              <button
                onClick={handleSave}
                className="btn btn-primary flex items-center gap-2"
              >
                <Save className="h-4 w-4" />
                Save
              </button>
            </div>
          </div>
        </div>
      )}
    </Layout>
  );
}
