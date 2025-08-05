// server.js - Final Version with Multi-Route Logic

// 1. Import all our tools
const express = require('express');
const Papa = require('papaparse');
const fs = require('fs');
const path = require('path');
const dijkstra = require('dijkstrajs');

const app = express();
const port = 3000;

// --- DATA LOADING & GRAPH BUILDING ---
console.log("--- Starting Server ---");

let allLocations = [];
let nodeNameMap = {};
let baseTravelGraph = {};
let routes = []; // Make routes accessible to the API handler

try {
    console.log("Step 1: Reading CSV files from /data folder...");
    const nodesCSV = fs.readFileSync(path.join(__dirname, 'data', 'Nodes.csv'), 'utf8');
    let routesCSV = fs.readFileSync(path.join(__dirname, 'data', 'Routes.csv'), 'utf8');
    const destinationsCSV = fs.readFileSync(path.join(__dirname, 'data', 'Destinations.csv'), 'utf8');
    console.log("CSV files read successfully.");

    // ** ROBUST DATA CLEANING **
    const routesLines = routesCSV.split('\n');
    let headerRowIndex = -1;
    for(let i = 0; i < routesLines.length; i++) {
        if (routesLines[i].trim().startsWith('NodeID,DestinationID,Method')) {
            headerRowIndex = i;
            break;
        }
    }
    if (headerRowIndex !== -1) {
        routesCSV = routesLines.slice(headerRowIndex).join('\n');
        console.log("Cleaned extra lines from Routes.csv.");
    }

    console.log("Step 2: Parsing CSV data...");
    const nodes = Papa.parse(nodesCSV, { header: true, skipEmptyLines: true }).data;
    // Assign parsed routes to the higher-scoped variable
    routes = Papa.parse(routesCSV, { header: true, skipEmptyLines: true }).data;
    const destinations = Papa.parse(destinationsCSV, { header: true, skipEmptyLines: true }).data;
    console.log(`Parsed ${nodes.length} nodes and ${routes.length} routes.`);
    
    // Create a combined list of all possible start/end points for autocomplete
    const locationSet = new Set();
    nodes.forEach(node => {
        if (node.NodeID && node.NodeName) {
            const id = node.NodeID.trim();
            const name = node.NodeName.trim();
            locationSet.add(JSON.stringify({ id, name }));
            nodeNameMap[id] = name;
        }
    });
    destinations.forEach(dest => {
        if (dest.DestinationID && (dest.DesitnationName || dest.DestinationName)) {
            const id = dest.DestinationID.trim();
            const name = (dest.DesitnationName || dest.DestinationName).trim();
            locationSet.add(JSON.stringify({ id, name }));
            if (!nodeNameMap[id]) {
                nodeNameMap[id] = name;
            }
        }
    });
    allLocations = Array.from(locationSet).map(item => JSON.parse(item));
    console.log(`Loaded ${allLocations.length} unique locations for autocomplete.`);

    // 3. Build the Travel Graph
    console.log("Step 3: Building the travel graph...");
    nodes.forEach(node => {
        if (node.NodeID) baseTravelGraph[node.NodeID.trim()] = {};
    });

    routes.forEach(route => {
        const start = (route.NodeID || route.StartNodeID)?.trim();
        const end = (route.DestinationID || route.EndNodeID)?.trim();
        
        if (!start || !end) {
            console.log(`[GRAPH_WARNING] Skipping route with missing start/end:`, route);
            return;
        }
        
        if (typeof baseTravelGraph[start] === 'undefined') {
            console.log(`[GRAPH_ERROR] Start node '${start}' from routes file does not exist in nodes file!`);
            return;
        }
        if (typeof baseTravelGraph[end] === 'undefined') {
             console.log(`[GRAPH_ERROR] End node '${end}' from routes file does not exist in nodes file!`);
             return;
        }

        const weight = parseInt(route.PassiveTime_Secs || 0) + parseInt(route.ActiveTime_Secs || 0);

        if (!isNaN(weight)) {
            baseTravelGraph[start][end] = weight;
        } else {
            console.log(`[GRAPH_WARNING] Skipping route with invalid weight:`, route);
        }
    });
    console.log("Travel graph built successfully. Server is ready.");

    // 4. Create API Endpoints
    app.get('/api/locations', (req, res) => {
        res.json(allLocations);
    });

    // --- NEW MULTI-ROUTE HANDLER ---
    app.get('/api/route', (req, res) => {
        const { startNode, endNode } = req.query;
        console.log(`\n--- New Multi-Route Request: ${startNode} -> ${endNode} ---`);
    
        let foundPaths = new Map();
    
        // --- Path 1: Find the absolute fastest route ---
        try {
            const pathIds = dijkstra.find_path(baseTravelGraph, startNode, endNode);
            foundPaths.set(JSON.stringify(pathIds), pathIds);
            console.log("Found primary path.");
        } catch(e) {
            console.log("Could not find the primary path.");
        }
    
        // --- Find Alternatives by removing edges from the best path ---
        const primaryPath = foundPaths.values().next().value;
        if (primaryPath && primaryPath.length > 1) {
            for (let i = 0; i < primaryPath.length - 1; i++) {
                let tempGraph = JSON.parse(JSON.stringify(baseTravelGraph));
                const u = primaryPath[i];
                const v = primaryPath[i+1];
                
                // Temporarily "break" one leg of the best journey
                delete tempGraph[u][v];
    
                try {
                    const alternativePathIds = dijkstra.find_path(tempGraph, startNode, endNode);
                    // Only add it if it's a genuinely new path
                    if (!foundPaths.has(JSON.stringify(alternativePathIds))) {
                         foundPaths.set(JSON.stringify(alternativePathIds), alternativePathIds);
                         console.log(`Found alternative path by removing ${u}->${v}`);
                    }
                } catch(e) {
                    // It's normal for some removals to result in no path
                }
            }
        }
        
        if (foundPaths.size === 0) {
            console.log("ERROR: No paths found at all.");
            return res.status(404).json({ error: `No path could be found from ${startNode} to ${endNode}.` });
        }
    
        // Process all unique paths found into the detailed format the frontend expects
        let allPaths = [];
        for (const pathIds of foundPaths.values()) {
            let totalTime = 0;
            let totalCost = 0;
            const methods = new Set();
            for (let j = 0; j < pathIds.length - 1; j++) {
                const segmentStartId = pathIds[j];
                const segmentEndId = pathIds[j + 1];
                
                const routeInfo = routes.find(r => {
                    const routeStart = (r.NodeID || r.StartNodeID)?.trim();
                    const routeEnd = (r.DestinationID || r.EndNodeID)?.trim();
                    return routeStart === segmentStartId && routeEnd === segmentEndId;
                });

                if (routeInfo) {
                    totalTime += parseInt(routeInfo.PassiveTime_Secs || 0) + parseInt(routeInfo.ActiveTime_Secs || 0);
                    totalCost += parseInt(routeInfo.GoldCost || 0);
                    if (routeInfo.Method) {
                        methods.add(routeInfo.Method.trim());
                    }
                }
            }
            const pathWithNames = pathIds.map(id => nodeNameMap[id] || id);
            allPaths.push({
                path: pathWithNames,
                totalTime, totalCost, methods: Array.from(methods)
            });
        }
        
        // Sort paths by total time and return the top 3
        allPaths.sort((a, b) => a.totalTime - b.totalTime);
        console.log(`SUCCESS: Returning ${allPaths.length} unique routes.`);
        res.json({ routes: allPaths.slice(0, 3) });
    });

} catch (error) {
    console.error("CRITICAL SERVER ERROR:", error);
    process.exit(1);
}

// 5. Serve the Frontend
app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'g2g-full-app.html'));
});
app.use(express.static(path.join(__dirname)));

app.listen(port, () => {
    console.log(`Gadgetzan2Grimrail server listening at http://localhost:${port}`);
});
