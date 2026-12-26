import { createRoot } from 'react-dom/client';
import { useEffect, useRef, useState } from 'react';
import { apiOrigin, request } from './api.js';
import './styles.css';

const storageKey = 'fieldnote-session';
const imageTypes = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
const formatDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

function readSession() {
  try {
    const session = JSON.parse(sessionStorage.getItem(storageKey));
    return session?.token && session?.user?.username ? session : null;
  } catch {
    return null;
  }
}

function Avatar({ name = '', small = false }) {
  const tone = name ? name.toLowerCase().charCodeAt(0) % 4 : 0;
  return <span aria-hidden="true" className={`avatar tone-${tone}${small ? ' small' : ''}`}>{name ? name.slice(0, 2).toUpperCase() : '+'}</span>;
}

function AuthDialog({ mode, setMode, onSession }) {
  const dialog = useRef(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const signup = mode === 'signup';

  useEffect(() => {
    if (mode && !dialog.current.open) dialog.current.showModal();
    if (!mode && dialog.current.open) dialog.current.close();
  }, [mode]);

  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    const body = Object.fromEntries(new FormData(event.currentTarget));
    try {
      onSession(await request(`/auth/${mode}`, { method: 'POST', body }));
    } catch (failure) {
      setError(failure.message);
    } finally {
      setBusy(false);
    }
  }

  function dismiss() {
    setError('');
    setMode(null);
  }

  return (
    <dialog ref={dialog} aria-labelledby="auth-title" onCancel={event => { event.preventDefault(); if (!busy) dismiss(); }}>
      <div className="dialog-heading">
        <h2 id="auth-title">{signup ? 'Create your account' : 'Sign in to Fieldnote'}</h2>
        <button className="icon-button" type="button" aria-label="Close" onClick={dismiss} disabled={busy}>×</button>
      </div>
      {mode && <form className="auth-form" onSubmit={submit} key={mode}>
        {signup && <label>Username<input name="username" autoComplete="username" minLength={3} maxLength={24} required /></label>}
        <label>Email<input name="email" type="email" autoComplete={signup ? 'email' : 'username'} maxLength={254} required /></label>
        <label>Password<input name="password" type="password" autoComplete={signup ? 'new-password' : 'current-password'} minLength={signup ? 8 : undefined} maxLength={72} required /></label>
        {error && <p className="error" role="alert">{error}</p>}
        <button className="button primary" disabled={busy}>{busy ? 'Please wait…' : signup ? 'Create account' : 'Sign in'}</button>
        <button className="text-button" type="button" disabled={busy} onClick={() => { setError(''); setMode(signup ? 'login' : 'signup'); }}>
          {signup ? 'Already have an account? Sign in' : 'New to Fieldnote? Create an account'}
        </button>
      </form>}
    </dialog>
  );
}

function Composer({ user, onPost, openAuth, createPost }) {
  const [draft, setDraft] = useState('');
  const [image, setImage] = useState(null);
  const [preview, setPreview] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const picker = useRef(null);

  useEffect(() => {
    if (!image) { setPreview(''); return; }
    const url = URL.createObjectURL(image);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [image]);

  function selectImage(event) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (!imageTypes.includes(file.type) || file.size > 3 * 1024 * 1024) {
      setError('Choose a JPEG, PNG, WebP or GIF up to 3 MB.');
      return;
    }
    setError('');
    setImage(file);
  }

  async function submit(event) {
    event.preventDefault();
    if ((!draft.trim() && !image) || busy) return;
    setBusy(true);
    setError('');
    const body = new FormData();
    body.set('text', draft.trim());
    if (image) body.set('image', image);
    try {
      const post = await createPost(body);
      setDraft('');
      setImage(null);
      onPost(post);
    } catch (failure) {
      setError(failure.message);
    } finally {
      setBusy(false);
    }
  }

  if (!user) return (
    <section className="card guest-composer" aria-label="Create a post">
      <Avatar />
      <div className="guest-copy"><strong>Share something with the feed</strong><span>Sign in to post photos, like, and comment.</span></div>
      <button className="button primary" onClick={() => openAuth('login')}>Sign in</button>
    </section>
  );

  return (
    <form className="card composer" onSubmit={submit} aria-label="Create a post">
      <div className="composer-input"><Avatar name={user.username} /><textarea aria-label="Post text" rows={3} maxLength={500} value={draft} onChange={event => setDraft(event.target.value)} placeholder="What would you like to share?" disabled={busy} /></div>
      {preview && <div className="attachment"><img src={preview} alt="Selected attachment preview" /><span>{image?.name}</span><button type="button" className="icon-button" aria-label="Remove image" onClick={() => setImage(null)} disabled={busy}>×</button></div>}
      {error && <p className="error" role="alert">{error}</p>}
      <div className="composer-actions">
        <button type="button" className="button secondary" onClick={() => picker.current.click()} disabled={busy}><span aria-hidden="true">▧</span> {image ? 'Change image' : 'Add image'}</button>
        <input className="visually-hidden" ref={picker} aria-label="Upload an image" type="file" accept={imageTypes.join(',')} onChange={selectImage} tabIndex={-1} />
        <span className="character-count">{draft.length}/500</span>
        <button className="button primary" disabled={busy || (!draft.trim() && !image)}>{busy ? 'Posting…' : 'Publish post'}</button>
      </div>
    </form>
  );
}

function PostCard({ post, user, changePost, write, openAuth }) {
  const [likeBusy, setLikeBusy] = useState(false);
  const [comments, setComments] = useState([]);
  const [expanded, setExpanded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [sending, setSending] = useState(false);
  const [draft, setDraft] = useState('');
  const [error, setError] = useState('');
  const liked = Boolean(user && post.likes.includes(user.username));
  const path = `/posts/${post.id}`;

  async function like() {
    if (!user) return openAuth('login');
    if (likeBusy) return;
    const previous = { likes: post.likes, likeCount: post.likeCount };
    const likes = liked ? post.likes.filter(name => name !== user.username) : [...post.likes, user.username];
    changePost(post.id, { likes, likeCount: likes.length });
    setLikeBusy(true);
    setError('');
    try {
      changePost(post.id, await write(`${path}/like`, { method: 'PUT', body: { liked: !liked } }));
    } catch (failure) {
      changePost(post.id, previous);
      setError(failure.message);
    } finally {
      setLikeBusy(false);
    }
  }

  async function toggleComments() {
    setExpanded(!expanded);
    if (expanded) return;
    setLoading(true);
    setError('');
    try {
      const data = await request(`${path}/comments`);
      setComments(data.comments);
      changePost(post.id, { commentCount: data.comments.length });
    } catch (failure) {
      setError(failure.message);
    } finally {
      setLoading(false);
    }
  }

  async function sendComment(event) {
    event.preventDefault();
    if (!draft.trim() || sending) return;
    setSending(true);
    setError('');
    try {
      const { comment, commentCount } = await write(`${path}/comments`, { method: 'POST', body: { text: draft.trim() } });
      setComments(current => [...current, comment]);
      changePost(post.id, { commentCount });
      setDraft('');
    } catch (failure) {
      setError(failure.message);
    } finally {
      setSending(false);
    }
  }

  return (
    <article className="card post">
      <header className="post-meta"><Avatar name={post.author} /><div><strong>{post.author}</strong><time dateTime={post.createdAt}>{formatDate.format(new Date(post.createdAt))}</time></div></header>
      {post.text && <p className="post-text">{post.text}</p>}
      {post.image && <img className="post-image" src={`${apiOrigin}${post.image}`} alt={`Image shared by ${post.author}`} loading="lazy" />}
      <div className="post-actions">
        <button type="button" className={`button secondary reaction${liked ? ' liked' : ''}`} onClick={like} aria-pressed={liked} disabled={likeBusy}>
          <span aria-hidden="true">{liked ? '♥' : '♡'}</span> Like <span className="count">{post.likeCount}</span>
        </button>
        <button type="button" className="button secondary reaction" onClick={toggleComments} aria-expanded={expanded} aria-controls={`comments-${post.id}`} disabled={loading || sending}>
          <span aria-hidden="true">▤</span> Comments <span className="count">{post.commentCount}</span>
        </button>
      </div>
      {post.likes.length > 3 ? <details className="likes-list"><summary>Liked by {post.likes.slice(0, 3).join(', ')} +{post.likes.length - 3} more</summary><p>{post.likes.join(', ')}</p></details>
        : post.likes.length > 0 && <p className="like-summary">Liked by {post.likes.join(', ')}</p>}
      {error && <p className="error post-error" role="alert">{error}</p>}
      <section id={`comments-${post.id}`} className="comments" aria-label="Comments" hidden={!expanded}>
        {loading ? <p role="status">Loading comments…</p> : <>
          {comments.length ? <ul>{comments.map(comment => <li key={comment.id}><Avatar name={comment.username} small /><div><strong>{comment.username}</strong><p>{comment.text}</p></div></li>)}</ul> : <p>No comments yet.</p>}
          {user ? <form className="comment-form" onSubmit={sendComment}>
            <input aria-label="Write a comment" placeholder="Write a comment…" maxLength={280} value={draft} onChange={event => setDraft(event.target.value)} disabled={sending} />
            <button type="submit" className="button primary" disabled={sending || !draft.trim()}>{sending ? 'Sending…' : 'Comment'}</button>
          </form> : <button className="text-button" onClick={() => openAuth('login')}>Sign in to comment</button>}
        </>}
      </section>
    </article>
  );
}

function App() {
  const [session, setSession] = useState(readSession);
  const [auth, setAuth] = useState(null);
  const [posts, setPosts] = useState([]);
  const [cursor, setCursor] = useState(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const user = session?.user;

  function saveSession(value) {
    setSession(value);
    if (value) sessionStorage.setItem(storageKey, JSON.stringify(value));
    else sessionStorage.removeItem(storageKey);
    setAuth(null);
  }

  async function load(next, signal) {
    setBusy(true);
    setError('');
    try {
      const data = await request(`/posts${next ? `?cursor=${encodeURIComponent(next)}` : ''}`, { signal });
      setPosts(current => next ? [...current, ...data.posts.filter(post => !current.some(existing => existing.id === post.id))] : data.posts);
      setCursor(data.nextCursor);
    } catch (failure) {
      if (!signal?.aborted) setError(failure.message);
    } finally {
      if (!signal?.aborted) setBusy(false);
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    load(null, controller.signal);
    return () => controller.abort();
  }, []);

  async function write(path, options) {
    try {
      return await request(path, { ...options, token: session?.token });
    } catch (failure) {
      if (failure.status === 401) {
        saveSession(null);
        setAuth('login');
      }
      throw failure;
    }
  }

  function changePost(id, patch) {
    setPosts(current => current.map(post => post.id === id ? { ...post, ...patch } : post));
  }

  return (
    <>
      <a className="skip-link" href="#feed">Skip to feed</a>
      <header className="topbar"><div className="topbar-inner">
        <a className="brand" href="#top"><span className="brand-mark" aria-hidden="true"><i /><i /></span>Fieldnote</a>
        <div className="account-actions">
          {user ? <><span className="account-name"><Avatar name={user.username} small /> <span>{user.username}</span></span><button className="button outline" onClick={() => saveSession(null)}>Sign out</button></> :
            <><button className="button outline" onClick={() => setAuth('login')}>Sign in</button><button className="button accent" onClick={() => setAuth('signup')}>Create account</button></>}
        </div>
      </div></header>
      <main id="top" className="shell">
        <div className="feed-title"><h1>Social feed</h1><p>Share a thought or a photo and join the conversation.</p></div>
        <Composer user={user} openAuth={setAuth} createPost={body => write('/posts', { method: 'POST', body })} onPost={post => setPosts(current => [post, ...current.filter(item => item.id !== post.id)])} />
        <section id="feed" className="feed" aria-labelledby="feed-title" tabIndex={-1}>
          <header className="feed-heading"><h2 id="feed-title">Latest posts</h2><button className="text-button" disabled={busy} onClick={() => load(null)}>Refresh feed</button></header>
          {error && <div className="card feed-message" role="alert"><p>{error}</p><button className="button secondary" onClick={() => load(posts.length ? cursor : null)}>Try again</button></div>}
          {busy && posts.length === 0 && <div className="card feed-message" role="status">Loading the feed…</div>}
          {!busy && !error && posts.length === 0 && <div className="card empty"><span aria-hidden="true" className="empty-mark">▤</span><h3>No posts yet</h3><p>Be the first to share a note or photo.</p></div>}
          {posts.map(post => <PostCard key={post.id} post={post} user={user} changePost={changePost} write={write} openAuth={setAuth} />)}
          {cursor && <button className="button secondary load-more" disabled={busy} onClick={() => load(cursor)}>{busy ? 'Loading…' : 'Load more posts'}</button>}
        </section>
      </main>
      <AuthDialog mode={auth} setMode={setAuth} onSession={saveSession} />
    </>
  );
}

createRoot(document.getElementById('root')).render(<App />);
