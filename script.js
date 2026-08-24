document.addEventListener("DOMContentLoaded", () => {
  // --- Elemen DOM ---
  const ownerInput = document.getElementById("owner");
  const repoInput = document.getElementById("repo");
  const patInput = document.getElementById("pat");
  const loadFilesBtn = document.getElementById("load-files-btn");
  const saveFileBtn = document.getElementById("save-file-btn");
  const fileList = document.getElementById("file-list");
  const editorContainer = document.getElementById("editor-container");
  const currentFilenameEl = document.getElementById("current-filename");
  const statusMessageEl = document.getElementById("status-message");
  const urlSectionContainer = document.getElementById("url-section-container");
  const githubUrlInput = document.getElementById("github-url");
  const cdnUrlInput = document.getElementById("cdn-url");
  const purgeBtn = document.getElementById("purge-btn");

  const EDITABLE_FILE_EXTENSIONS = new Set([
    ".js",
    ".mjs",
    ".cjs",
    ".jsx",
    ".ts",
    ".tsx",
    ".json",
    ".jsonc",
    ".css",
    ".scss",
    ".html",
    ".md",
    ".txt",
    ".yml",
    ".yaml",
    ".xml",
    ".svg",
  ]);
  const EDITABLE_FILE_NAMES = new Set([
    ".env",
    ".env.local",
    ".gitignore",
    "dockerfile",
    "makefile",
  ]);
  const LANGUAGE_BY_EXTENSION = {
    ".js": "javascript",
    ".mjs": "javascript",
    ".cjs": "javascript",
    ".jsx": "javascript",
    ".ts": "typescript",
    ".tsx": "typescript",
    ".json": "json",
    ".jsonc": "json",
    ".css": "css",
    ".scss": "scss",
    ".html": "html",
    ".md": "markdown",
    ".yml": "yaml",
    ".yaml": "yaml",
    ".xml": "xml",
    ".svg": "xml",
  };
  const LANGUAGE_BY_FILENAME = {
    dockerfile: "dockerfile",
    makefile: "makefile",
  };

  // --- State Aplikasi ---
  let editor;
  let currentFile = { path: null, sha: null };
  let config = { owner: "", repo: "", token: "" };
  let isSaving = false;

  // --- Fungsi Bantuan untuk Encoding ---

  // Menerjemahkan Base64 ke String UTF-8 (untuk MEMBACA file)
  function b64DecodeUnicode(str) {
    const binaryString = atob(str);
    const bytes = new Uint8Array(binaryString.length);
    for (let i = 0; i < binaryString.length; i++) {
      bytes[i] = binaryString.charCodeAt(i);
    }
    return new TextDecoder("utf-8").decode(bytes);
  }

  // Menerjemahkan String UTF-8 ke Base64 (untuk MENYIMPAN file)
  function b64EncodeUnicode(str) {
    const bytes = new TextEncoder().encode(str);
    let binaryString = "";
    bytes.forEach((byte) => {
      binaryString += String.fromCharCode(byte);
    });
    return btoa(binaryString);
  }

  const getFileExtension = (path) => {
    const fileName = path.split("/").pop().toLowerCase();
    const lastDotIndex = fileName.lastIndexOf(".");
    return lastDotIndex === -1 ? "" : fileName.slice(lastDotIndex);
  };

  const getFileName = (path) => path.split("/").pop().toLowerCase();

  const isSupportedEditablePath = (path) => {
    const fileName = getFileName(path);
    return (
      EDITABLE_FILE_NAMES.has(fileName) ||
      EDITABLE_FILE_EXTENSIONS.has(getFileExtension(path))
    );
  };

  const isEditableFile = (file) =>
    file.type === "file" && isSupportedEditablePath(file.name);

  const sortFilesByPath = (files) =>
    files.sort((a, b) =>
      a.path.localeCompare(b.path, undefined, { sensitivity: "base" })
    );

  const isValidEditablePath = (path) => {
    const trimmedPath = path.trim();
    if (
      !trimmedPath ||
      trimmedPath.startsWith("/") ||
      trimmedPath.endsWith("/") ||
      trimmedPath.includes("//") ||
      trimmedPath
        .split("/")
        .some((segment) => !segment || segment === "." || segment === "..")
    ) {
      return false;
    }
    return isSupportedEditablePath(trimmedPath);
  };

  const getLanguageForPath = (path) => {
    const fileName = getFileName(path);
    return (
      LANGUAGE_BY_FILENAME[fileName] ||
      LANGUAGE_BY_EXTENSION[getFileExtension(path)] ||
      "plaintext"
    );
  };

  const setEditorLanguage = (path) => {
    if (!editor) return;
    const model = editor.getModel();
    if (model) {
      monaco.editor.setModelLanguage(model, getLanguageForPath(path));
    }
  };

  const encodeRepoPath = (path) =>
    path
      .split("/")
      .map((segment) => encodeURIComponent(segment))
      .join("/");

  const getContentsUrl = (path = "", query = "") => {
    const encodedPath = path ? `/${encodeRepoPath(path)}` : "";
    return `https://api.github.com/repos/${config.owner}/${config.repo}/contents${encodedPath}${query}`;
  };

  const getDirectoryFiles = async (path = "") => {
    const query = `?t=${Date.now()}`;
    const response = await fetch(getContentsUrl(path, query), {
      headers: { Authorization: `Bearer ${config.token}` },
    });
    if (!response.ok) throw new Error(`HTTP error! status: ${response.status}`);

    const entries = await response.json();
    if (!Array.isArray(entries)) return [];

    const editableFiles = entries.filter(isEditableFile);
    const directories = entries.filter((entry) => entry.type === "dir");
    const nestedFiles = await Promise.all(
      directories.map((directory) => getDirectoryFiles(directory.path))
    );

    return editableFiles.concat(...nestedFiles);
  };

  const findFileItemByPath = (path) =>
    Array.from(fileList.querySelectorAll(".file-item")).find(
      (item) => item.dataset.path === path
    );

  // --- Inisialisasi Monaco Editor ---
  require.config({
    paths: { vs: "https://cdn.jsdelivr.net/npm/monaco-editor@0.49.0/min/vs" },
  });
  require(["vs/editor/editor.main"], () => {
    editor = monaco.editor.create(editorContainer, {
      value: "Select a file from the list to start editing",
      language: "plaintext",
      theme: "vs-dark",
      automaticLayout: true,
    });

    // Menambahkan aksi Ctrl+S / Cmd+S untuk menyimpan
    editor.addAction({
      id: "save-file",
      label: "Save File",
      keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS],
      run: handleSave,
    });

    // Listener tambahan untuk memastikan shortcut save dicegat dengan benar
    editor.getDomNode().addEventListener("keydown", (e) => {
      // Cek apakah tombol yang ditekan adalah Ctrl+S (Windows) atau Cmd+S (Mac)
      if ((e.ctrlKey || e.metaKey) && e.key === "s") {
        // 1. Mencegah aksi default browser (dialog "Save As...")
        e.preventDefault();

        // 2. Menjalankan fungsi simpan kustom kita
        handleSave();
      }
    });
  });

  // --- Fungsi ---

  // Menyimpan config ke localStorage
  const saveConfig = () => {
    config.owner = ownerInput.value;
    config.repo = repoInput.value;
    config.token = patInput.value;
    localStorage.setItem(
      "githubEditorConfig",
      JSON.stringify({
        owner: config.owner,
        repo: config.repo,
        token: config.token,
      })
    );
  };

  // Memuat config dari localStorage
  const loadConfig = () => {
    try {
      const savedConfig = JSON.parse(localStorage.getItem("githubEditorConfig"));
      if (savedConfig) {
        ownerInput.value = savedConfig.owner || "";
        repoInput.value = savedConfig.repo || "";
        patInput.value = savedConfig.token || "";
        config = {
          owner: ownerInput.value,
          repo: repoInput.value,
          token: patInput.value,
        };
      }
    } catch (error) {
      localStorage.removeItem("githubEditorConfig");
      updateStatus(
        "Saved configuration was invalid and has been reset.",
        "error",
        5000
      );
    }
  };

  // Menampilkan status pesan
  const updateStatus = (message, type, duration = 3000) => {
    statusMessageEl.textContent = message;
    statusMessageEl.className = `status ${type}`;
    if (duration) {
      setTimeout(() => {
        statusMessageEl.className = "status";
      }, duration);
    }
  };

  // API Call: Mendapatkan daftar file
  const getRepoFiles = async () => {
    saveConfig();
    updateStatus("Loading files...", "loading", null);

    while (fileList.firstChild) {
      fileList.removeChild(fileList.firstChild);
    }

    try {
      const editableFiles = sortFilesByPath(await getDirectoryFiles());

      if (editableFiles.length === 0) {
        const noFilesMessage = document.createElement("p");
        noFilesMessage.textContent = "No supported editable files found.";
        noFilesMessage.style.color = "var(--text-dark)";
        noFilesMessage.style.padding = "10px";
        fileList.appendChild(noFilesMessage);
      }

      editableFiles.forEach((file) => {
        const fileItem = document.createElement("div");
        fileItem.className = "file-item";
        fileItem.dataset.path = file.path;
        fileItem.dataset.sha = file.sha;

        const fileName = document.createElement("span");
        fileName.className = "file-item-name";
        fileName.textContent = file.path;

        const actionsWrapper = document.createElement("div");
        actionsWrapper.className = "file-actions";

        const optionsBtn = document.createElement("button");
        optionsBtn.className = "options-btn";
        optionsBtn.innerHTML = "&#8942;"; // Three dots icon

        const dropdown = document.createElement("div");
        dropdown.className = "dropdown-menu";

        const renameBtn = document.createElement("button");
        renameBtn.textContent = "Rename";
        renameBtn.dataset.action = "rename";

        const deleteBtn = document.createElement("button");
        deleteBtn.textContent = "Delete";
        deleteBtn.dataset.action = "delete";

        dropdown.append(renameBtn, deleteBtn);
        actionsWrapper.append(optionsBtn, dropdown);
        fileItem.append(fileName, actionsWrapper);
        fileList.appendChild(fileItem);
      });
      updateStatus("Files loaded!", "success");
    } catch (error) {
      updateStatus(`Error: ${error.message}`, "error");
    }
  };

  // API Call: Mendapatkan konten file
  const getFileContent = async (path) => {
    updateStatus(`Loading ${path}...`, "loading", null);
    try {
      const response = await fetch(getContentsUrl(path), {
        headers: { Authorization: `Bearer ${config.token}` },
      });
      if (!response.ok)
        throw new Error(`HTTP error! status: ${response.status}`);
      const data = await response.json();
      currentFile = { path: data.path, sha: data.sha }; // Simpan path dan sha
      setEditorLanguage(data.path);
      editor.setValue(b64DecodeUnicode(data.content)); // Gunakan decoder khusus
      updateStatus("File loaded successfully!", "success");
      displayFileInfo(data.path);
    } catch (error) {
      updateStatus(`Error: ${error.message}`, "error");
    }
  };

  // API Call: Menyimpan file
  const handleSave = async () => {
    // 1. Cek apakah proses simpan lain sedang berjalan
    if (isSaving) {
      updateStatus("Already saving, please wait...", "loading", 1500);
      return;
    }
    if (!currentFile.path) {
      updateStatus("No file selected to save!", "error");
      return;
    }

    try {
      // 2. Kunci proses simpan
      isSaving = true;
      updateStatus("Saving...", "loading", null);

      const content = editor.getValue();
      const response = await fetch(getContentsUrl(currentFile.path), {
        method: "PUT",
        headers: { Authorization: `Bearer ${config.token}` },
        body: JSON.stringify({
          message: `docs: update ${currentFile.path} from web editor`,
          content: b64EncodeUnicode(content),
          sha: currentFile.sha,
        }),
      });

      if (!response.ok) {
        // Jika error 409, beri pesan yang jelas
        if (response.status === 409) {
          throw new Error(
            "Conflict (409): File has been updated elsewhere. Please reload the file."
          );
        }
        throw new Error(`HTTP error! status: ${response.status}`);
      }

      const data = await response.json();
      currentFile.sha = data.content.sha; // Update sha dengan yang baru
      updateStatus("File saved successfully!", "success");
      handlePurge();
    } catch (error) {
      updateStatus(`Error: ${error.message}`, "error", 5000);
    } finally {
      // 3. Lepaskan kunci setelah semua proses selesai
      isSaving = false;
    }
  };

  const renameFileModal = document.getElementById("rename-file-modal");
  const renameOldFilenameEl = document.getElementById("rename-old-filename");
  const renameNewFilenameInput = document.getElementById("rename-new-filename");
  const confirmRenameBtn = document.getElementById("confirm-rename-btn");
  const cancelRenameBtn = document.getElementById("cancel-rename-btn");

  const deleteFileModal = document.getElementById("delete-file-modal");
  const deleteFilenameEl = document.getElementById("delete-filename");
  const confirmDeleteBtn = document.getElementById("confirm-delete-btn");
  const cancelDeleteBtn = document.getElementById("cancel-delete-btn");

  // API Call: Membuat file baru
  const handleCreateFile = async () => {
    const filename = newFilenameInput.value.trim();
    if (!isValidEditablePath(filename)) {
      updateStatus(
        "Enter a supported filename, such as data.json or scripts/app.js.",
        "error",
        5000
      );
      return;
    }

    updateStatus(`Creating ${filename}...`, "loading", null);
    newFileModal.style.display = "none"; // Sembunyikan modal

    try {
      // Konten awal untuk file baru (string kosong di-encode)
      const initialContent = b64EncodeUnicode("");

      const response = await fetch(getContentsUrl(filename), {
        method: "PUT",
        headers: { Authorization: `Bearer ${config.token}` },
        body: JSON.stringify({
          message: `feat: create ${filename}`,
          content: initialContent,
        }),
      });

      if (response.status === 422) {
        throw new Error(`File '${filename}' already exists.`);
      }
      if (!response.ok) {
        throw new Error(`HTTP error! status: ${response.status}`);
      }

      updateStatus(`File '${filename}' created successfully!`, "success");
      newFilenameInput.value = ""; // Kosongkan input
      getRepoFiles(); // Muat ulang daftar file untuk menampilkan file baru
    } catch (error) {
      updateStatus(`Error: ${error.message}`, "error", 5000);
    }
  };

  // API Call: Mengubah nama file (Create new + Delete old)
  const handleRenameFile = async (oldPath, newName, sha) => {
    newName = newName.trim();
    if (!isValidEditablePath(newName)) {
      updateStatus(
        "Invalid filename. Use a supported editable extension.",
        "error",
        5000
      );
      return;
    }

    updateStatus(`Renaming to ${newName}...`, "loading", null);
    renameFileModal.style.display = "none";

    try {
      // 1. Baca konten file lama
      const fileResponse = await fetch(getContentsUrl(oldPath), {
        headers: { Authorization: `Bearer ${config.token}` },
      });
      if (!fileResponse.ok)
        throw new Error("Could not read the original file.");
      const fileData = await fileResponse.json();

      // 2. Buat file baru dengan konten yang sama
      const createResponse = await fetch(getContentsUrl(newName), {
        method: "PUT",
        headers: { Authorization: `Bearer ${config.token}` },
        body: JSON.stringify({
          message: `refactor: rename ${oldPath} to ${newName}`,
          content: fileData.content, // Konten sudah dalam Base64
        }),
      });
      if (!createResponse.ok) throw new Error("Could not create the new file.");

      // 3. Hapus file lama
      await handleDeleteFile(oldPath, sha, false); // `false` untuk tidak menampilkan status

      updateStatus("File renamed successfully!", "success");

      // Jika file yang di-rename sedang dibuka, clear editor
      if (currentFile.path === oldPath) {
        setEditorLanguage("");
        editor.setValue(
          "File has been renamed. Please select it from the list."
        );
        currentFilenameEl.textContent = "Select a file";
        urlSectionContainer.style.display = "none";
        currentFile = { path: null, sha: null };
      }

      getRepoFiles(); // Muat ulang daftar
    } catch (error) {
      updateStatus(`Rename failed: ${error.message}`, "error", 5000);
    }
  };

  // API Call: Menghapus file

  const handleDeleteFile = async (path, sha, showStatus = true) => {
    if (showStatus) {
      updateStatus(`Deleting ${path}...`, "loading", null);
      deleteFileModal.style.display = "none";
    }

    try {
      const response = await fetch(getContentsUrl(path), {
        method: "DELETE",
        headers: { Authorization: `Bearer ${config.token}` },
        body: JSON.stringify({
          message: `feat: delete ${path}`,
          sha: sha,
        }),
      });
      if (!response.ok)
        throw new Error(`HTTP error! status: ${response.status}`);

      if (showStatus) updateStatus("File deleted successfully!", "success");

      // --- OPTIMISASI: Hapus item langsung dari UI ---
      const itemToDelete = findFileItemByPath(path);
      if (itemToDelete) {
        itemToDelete.remove();
      }
      // ---------------------------------------------

      if (currentFile.path === path) {
        setEditorLanguage("");
        editor.setValue("File has been deleted.");
        currentFilenameEl.textContent = "Select a file";
        urlSectionContainer.style.display = "none";
        currentFile = { path: null, sha: null };
      }

      // Tidak perlu memanggil getRepoFiles() lagi karena UI sudah diperbarui
      // getRepoFiles();
    } catch (error) {
      if (showStatus)
        updateStatus(`Delete failed: ${error.message}`, "error", 5000);
    }
  };

  // API Call: Purge CDN Cache
  const handlePurge = async () => {
    const cdnUrl = `https://purge.jsdelivr.net/gh/${config.owner}/${
      config.repo
    }/${encodeRepoPath(currentFile.path)}`;
    updateStatus("Purging CDN cache...", "loading", null);
    try {
      await fetch(cdnUrl);
      updateStatus("CDN cache purged!", "success");
    } catch (error) {
      updateStatus("Failed to purge cache.", "error");
    }
  };

  // Menampilkan info file dan URL
  const displayFileInfo = (path) => {
    currentFilenameEl.textContent = path;
    githubUrlInput.value = `https://github.com/${config.owner}/${
      config.repo
    }/blob/main/${encodeRepoPath(path)}`;
    cdnUrlInput.value = `https://cdn.jsdelivr.net/gh/${config.owner}/${
      config.repo
    }/${encodeRepoPath(path)}`;
    urlSectionContainer.style.display = "grid";
  };

  // --- Event Listeners ---
  loadFilesBtn.addEventListener("click", getRepoFiles);
  saveFileBtn.addEventListener("click", handleSave);

  // GANTI EVENT LISTENER LAMA DENGAN YANG INI
  fileList.addEventListener("click", (e) => {
    const target = e.target;
    const fileItem = target.closest(".file-item");

    if (!fileItem) return;

    const path = fileItem.dataset.path;
    const sha = fileItem.dataset.sha;

    // Aksi untuk tombol opsi (rename/delete)
    if (target.matches(".options-btn")) {
      const dropdown = fileItem.querySelector(".dropdown-menu");
      // Tutup semua dropdown lain
      document
        .querySelectorAll(".dropdown-menu.show")
        .forEach((d) => d !== dropdown && d.classList.remove("show"));
      dropdown.classList.toggle("show");
      return;
    }
    if (target.closest(".dropdown-menu")) {
      const action = target.dataset.action;
      if (action === "rename") {
        renameOldFilenameEl.textContent = path;
        renameNewFilenameInput.value = path;
        renameFileModal.dataset.oldPath = path;
        renameFileModal.dataset.sha = sha;
        renameFileModal.style.display = "flex";
        renameNewFilenameInput.focus();
      } else if (action === "delete") {
        deleteFilenameEl.textContent = path;
        deleteFileModal.dataset.path = path;
        deleteFileModal.dataset.sha = sha;
        deleteFileModal.style.display = "flex";
      }
      return;
    }

    // Aksi default: membuka file
    const activeItem = fileList.querySelector(".active");
    if (activeItem) activeItem.classList.remove("active");
    fileItem.classList.add("active");

    getFileContent(path);
  });

  // Tutup dropdown jika klik di luar
  document.addEventListener("click", (e) => {
    if (!e.target.closest(".file-actions")) {
      document
        .querySelectorAll(".dropdown-menu.show")
        .forEach((d) => d.classList.remove("show"));
    }
  });

  // --- Event listener untuk modal-modal baru ---
  cancelRenameBtn.addEventListener(
    "click",
    () => (renameFileModal.style.display = "none")
  );
  confirmRenameBtn.addEventListener("click", () => {
    const oldPath = renameFileModal.dataset.oldPath;
    const sha = renameFileModal.dataset.sha;
    const newName = renameNewFilenameInput.value;
    handleRenameFile(oldPath, newName, sha);
  });

  cancelDeleteBtn.addEventListener(
    "click",
    () => (deleteFileModal.style.display = "none")
  );
  confirmDeleteBtn.addEventListener("click", () => {
    const path = deleteFileModal.dataset.path;
    const sha = deleteFileModal.dataset.sha;
    handleDeleteFile(path, sha);
  });

  document.querySelectorAll(".copy-btn").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      const targetInputId = e.target.dataset.target;
      const inputEl = document.getElementById(targetInputId);
      inputEl.select();
      document.execCommand("copy");
      updateStatus("URL copied!", "success");
    });
  });

  purgeBtn.addEventListener("click", handlePurge);

  const newFileBtn = document.getElementById("new-file-btn");
  const newFileModal = document.getElementById("new-file-modal");
  const newFilenameInput = document.getElementById("new-filename");
  const createFileBtn = document.getElementById("create-file-btn");
  const cancelCreateBtn = document.getElementById("cancel-create-btn");

  // Event listener untuk modal file baru
  newFileBtn.addEventListener("click", () => {
    newFileModal.style.display = "flex";
    newFilenameInput.focus();
  });

  cancelCreateBtn.addEventListener("click", () => {
    newFileModal.style.display = "none";
  });

  createFileBtn.addEventListener("click", handleCreateFile);

  // Izinkan menekan Enter di input untuk membuat file
  newFilenameInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      handleCreateFile();
    }
  });

  // Muat konfigurasi saat halaman dibuka
  loadConfig();
});
