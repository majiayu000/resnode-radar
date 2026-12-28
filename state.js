export const state = {
  payload: null,
  products: [],
  activeCategory: "all",
  activeSort: "recommend",
  // Blank facets are never offered; the empty string means no dropdown selection.
  filters: {
    search: "",
    region: "",
    provider: "",
    ipType: "",
    status: "",
    price: ""
  },
  selected: new Set(),
  expanded: new Set()
};
